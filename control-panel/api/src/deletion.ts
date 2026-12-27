import { DynamoDBClient, DeleteItemCommand, GetItemCommand, PutItemCommand, QueryCommand, ScanCommand, type QueryCommandOutput, TransactWriteItemsCommand,
  UpdateItemCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { CognitoIdentityProviderClient, AdminDeleteUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';

type Item = Record<string, AttributeValue>;
type Key = { pk: AttributeValue; sk: AttributeValue };
const s = (value: string): AttributeValue => ({ S: value });
const text = (item: Item | undefined, field: string): string | undefined => (item?.[field] as { S?: string } | undefined)?.S;
const nameKey = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');

export interface DeletionConfig { authTable: string; clinicalTable: string; logoBucket: string; userPoolId: string; now?: () => Date }
export interface DeletionClients { dynamo: DynamoDBClient; cognito: CognitoIdentityProviderClient; s3: S3Client }
export interface DeletionResult { records: number; files: number; logins: number; sharedLogins: number }

/**
 * Permanently deletes one clinic. Every step can be repeated, and the clinic's own row goes last,
 * so a run that dies halfway is finished by pressing Delete again.
 * Clinical rows are found and deleted by key only; their contents are never requested.
 */
export async function deleteClinic(slug: string, clients: DeletionClients, config: DeletionConfig): Promise<DeletionResult> {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) || slug.length > 63) throw new Error('Invalid clinic');
  const { dynamo, cognito, s3 } = clients;
  const now = config.now ?? (() => new Date());
  const read = async (pk: string, sk: string) => (await dynamo.send(new GetItemCommand({
    TableName: config.authTable, Key: { pk: s(pk), sk: s(sk) }, ConsistentRead: true }))).Item as Item | undefined;
  const [clinic, leaving] = await Promise.all([read(`CLINIC#${slug}`, 'META'), read('CONTROL#OFFBOARDING', `SLUG#${slug}`)]);
  // Never trust the caller: re-check that the clinic is paused, the wait is over and a delete was confirmed.
  if (!clinic || (clinic.active as { BOOL?: boolean })?.BOOL !== false || text(leaving, 'status') !== 'deleting' ||
      !(Date.parse(text(leaving, 'deleteAfter') ?? '') <= now().getTime())) throw new Error('Clinic is not ready to delete');
  const customerId = text(clinic, 'customerId'); const branchName = text(clinic, 'branchName'); const displayName = text(clinic, 'displayName');
  if (!customerId || !branchName || !displayName) throw new Error('Clinic has no owner');

  const remove = async (table: string, keys: Key[]) => {
    for (let i = 0; i < keys.length; i += 20) {
      await Promise.all(keys.slice(i, i + 20).map((Key) => dynamo.send(new DeleteItemCommand({ TableName: table, Key }))));
    }
  };
  let records = 0;
  let start: Item | undefined;
  do {
    const page = await dynamo.send(new ScanCommand({ TableName: config.clinicalTable, ConsistentRead: true, ProjectionExpression: 'pk, sk',
      Select: 'SPECIFIC_ATTRIBUTES',
      // The closing # keeps "city" from ever matching "city-north".
      FilterExpression: 'pk = :clinic OR begins_with(pk, :prefix)',
      ExpressionAttributeValues: { ':clinic': s(`CLINIC#${slug}`), ':prefix': s(`CLINIC#${slug}#`) }, ExclusiveStartKey: start }));
    const keys = (page.Items ?? []) as Key[];
    await remove(config.clinicalTable, keys);
    records += keys.length; start = page.LastEvaluatedKey;
  } while (start);

  let files = 0;
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: config.logoBucket, Prefix: `clinics/${slug}/`, ContinuationToken: token }));
    for (const file of page.Contents ?? []) if (file.Key) { await s3.send(new DeleteObjectCommand({ Bucket: config.logoBucket, Key: file.Key })); files += 1; }
    token = page.NextContinuationToken;
  } while (token);

  let logins = 0; let sharedLogins = 0; start = undefined;
  do {
    const page: QueryCommandOutput = await dynamo.send(new QueryCommand({ TableName: config.authTable, ConsistentRead: true, KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': s(`CLINIC#${slug}`) }, ExclusiveStartKey: start }));
    for (const item of (page.Items ?? []) as Item[]) {
      const username = text(item, 'username'); const login = text(item, 'cognitoUsername');
      if (!text(item, 'sk')?.startsWith('STAFF#') || !username || !login) continue;
      if (login !== `${slug}.${username}`) { sharedLogins += 1; continue; }
      try { await cognito.send(new AdminDeleteUserCommand({ UserPoolId: config.userPoolId, Username: login })); logins += 1; }
      catch (error) { if (!(error instanceof Error && error.name === 'UserNotFoundException')) throw error; }
    }
    await remove(config.authTable, ((page.Items ?? []) as Item[]).filter((item) => text(item, 'sk') !== 'META').map(({ pk, sk }) => ({ pk, sk })));
    start = page.LastEvaluatedKey;
  } while (start);

  const at = now().toISOString();
  const event: Item = { sk: s(`${at}#${randomUUID()}`), scope: s(slug), actorSub: s('system'), action: s('clinic.deleted'), target: s(slug), at: s(at),
    changes: { M: { name: s(displayName), records: { N: String(records) }, logins: { N: String(logins) } } } };
  const gone = (pk: string, sk: string) => ({ Delete: { TableName: config.authTable, Key: { pk: s(pk), sk: s(sk) } } });
  const put = (item: Item) => ({ Put: { TableName: config.authTable, Item: item } });
  await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [
    { Delete: { TableName: config.authTable, Key: { pk: s(`CLINIC#${slug}`), sk: s('META') }, ConditionExpression: 'active = :false',
      ExpressionAttributeValues: { ':false': { BOOL: false } } } },
    gone(`CUSTOMER#${customerId}`, `BRANCH#${nameKey(branchName)}`), gone('CONTROL#BRANCHES', `SLUG#${slug}`), gone('CONTROL#OFFBOARDING', `SLUG#${slug}`),
    put({ pk: s('CONTROL#DELETED'), sk: s(`SLUG#${slug}`), slug: s(slug), displayName: s(displayName), deletedAt: s(at) }),
    put({ ...event, pk: s(`AUDIT#${slug}`) }), put({ ...event, pk: s('CONTROL#ACTIVITY') }),
  ] }));
  return { records, files, logins, sharedLogins };
}

/** Puts the clinic back in the panel as "could not finish" so an operator can press Delete again. */
export async function markDeletionFailed(slug: string, dynamo: DynamoDBClient, table: string, at = new Date().toISOString()): Promise<void> {
  await dynamo.send(new UpdateItemCommand({ TableName: table, Key: { pk: s('CONTROL#OFFBOARDING'), sk: s(`SLUG#${slug}`) },
    UpdateExpression: 'SET #status = :failed, #version = #version + :one', ConditionExpression: '#status = :deleting',
    ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
    ExpressionAttributeValues: { ':failed': s('failed'), ':deleting': s('deleting'), ':one': { N: '1' } } }));
  const event: Item = { sk: s(`${at}#${randomUUID()}`), scope: s(slug), actorSub: s('system'), action: s('deletion.failed'), target: s(slug), at: s(at), changes: { M: {} } };
  for (const pk of [`AUDIT#${slug}`, 'CONTROL#ACTIVITY']) await dynamo.send(new PutItemCommand({ TableName: table, Item: { ...event, pk: s(pk) } }));
}
