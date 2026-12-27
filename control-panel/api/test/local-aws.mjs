// A real copy of the stack's storage on a local AWS simulator (moto): same tables, same code, no AWS account.
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

registerHooks({ resolve(specifier, context, next) {
  if (specifier.endsWith('.js') && specifier.startsWith('.') && context.parentURL?.startsWith('file:') && !context.parentURL.includes('node_modules')) {
    const url = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
    if (existsSync(fileURLToPath(url))) return next(url.href, context);
  }
  return next(specifier, context);
} });
const { DynamoDBClient, CreateTableCommand, PutItemCommand, ScanCommand, GetItemCommand, DeleteItemCommand } = await import('@aws-sdk/client-dynamodb');
const { CognitoIdentityProviderClient, CreateUserPoolCommand, AdminGetUserCommand, AdminCreateUserCommand, AdminSetUserPasswordCommand } = await import('@aws-sdk/client-cognito-identity-provider');
const { S3Client, CreateBucketCommand, PutObjectCommand, ListObjectsV2Command } = await import('@aws-sdk/client-s3');
const { createControlApp } = await import('../src/core.ts');
const { DynamoControlRepository, CognitoStaffLookup } = await import('../src/aws.ts');
const { deleteClinic, markDeletionFailed } = await import('../src/deletion.ts');

export const ORIGIN = 'https://example123.cloudfront.net';
const ISSUER = 'https://cognito-idp.ap-south-1.amazonaws.com/operators';
export const CLAIMS = { iss: ISSUER, client_id: 'operator-client', token_use: 'access', sub: 'operator-1' };

export async function startLocalAws() {
  const port = await new Promise((resolve) => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); }); });
  const server = spawn('moto_server', ['-H', '127.0.0.1', '-p', String(port)], { stdio: 'ignore' });
  const base = { region: 'ap-south-1', endpoint: `http://127.0.0.1:${port}`, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } };
  const dynamo = new DynamoDBClient(base); const cognito = new CognitoIdentityProviderClient(base); const s3 = new S3Client({ ...base, forcePathStyle: true });
  // moto rebuilds the user on RESEND and loses the email; Cognito keeps the user and only sends again.
  const send = cognito.send.bind(cognito);
  cognito.send = (command) => (command.input.MessageAction === 'RESEND' ? Promise.resolve({}) : send(command));
  const table = (TableName) => dynamo.send(new CreateTableCommand({ TableName, BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
  for (let attempt = 0; ; attempt += 1) {
    try { if (!(await fetch(`${base.endpoint}/moto-api/`)).ok) throw new Error('not ready'); break; }
    catch (error) { if (attempt > 100) throw error; await new Promise((resolve) => setTimeout(resolve, 200)); }
  }
  await table('auth'); await table('clinical');
  await s3.send(new CreateBucketCommand({ Bucket: 'logos', CreateBucketConfiguration: { LocationConstraint: 'ap-south-1' } }));
  const pool = (await cognito.send(new CreateUserPoolCommand({ PoolName: 'staff' }))).UserPool.Id;
  const state = { now: null, failDeletion: false, workerError: null, pending: Promise.resolve() };
  const now = () => state.now ?? new Date();
  const worker = async (slug) => {
    try { state.result = await deleteClinic(slug, { dynamo, cognito, s3 }, { authTable: 'auth', clinicalTable: 'clinical', logoBucket: 'logos', userPoolId: pool, now }); }
    catch (error) { state.workerError = error; await markDeletionFailed(slug, dynamo, 'auth').catch(() => undefined); }
  };
  const app = createControlApp(new DynamoControlRepository(dynamo, 'auth'), new CognitoStaffLookup(cognito, pool), {
    publicOrigin: ORIGIN, operatorIssuer: ISSUER, operatorClientId: 'operator-client', allowedOperatorSubs: new Set(['operator-1', 'operator-2']),
    cursorSigningKey: 'cursor-secret-for-testing-only-32-characters', now },
  { async start(slug) { if (state.failDeletion) throw new Error('no worker'); state.pending = state.holdDeletion ? Promise.resolve() : worker(slug); } });
  async function call(method, path, payload, sub = 'operator-1') {
    const url = new URL(path, ORIGIN);
    const result = await app.handle({ method, path: decodeURIComponent(url.pathname), queryString: url.search.slice(1), verifiedJwtClaims: { ...CLAIMS, sub },
      headers: { origin: ORIGIN, 'content-type': 'application/json' }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    return { status: result.statusCode, body: JSON.parse(result.body) };
  }
  const rows = async (name) => (await dynamo.send(new ScanCommand({ TableName: name }))).Items;
  return { app, call, state, worker, rows, dynamo, cognito, s3, pool,
    put: (TableName, Item) => dynamo.send(new PutItemCommand({ TableName, Item })),
    get: async (TableName, pk, sk) => (await dynamo.send(new GetItemCommand({ TableName, Key: { pk: { S: pk }, sk: { S: sk } } }))).Item,
    login: (Username) => cognito.send(new AdminGetUserCommand({ UserPoolId: pool, Username })).catch(() => null),
    makeLogin: (Username) => cognito.send(new AdminCreateUserCommand({ UserPoolId: pool, Username, UserAttributes: [{ Name: 'email', Value: 'x@example.com' }] })),
    setPassword: (Username) => cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: pool, Username, Password: 'Correct-Horse-9', Permanent: true })),
    logo: (Key) => s3.send(new PutObjectCommand({ Bucket: 'logos', Key, Body: 'x' })),
    logos: async () => ((await s3.send(new ListObjectsV2Command({ Bucket: 'logos' }))).Contents ?? []).map((file) => file.Key),
    DeleteItemCommand, stop: () => server.kill() };
}
