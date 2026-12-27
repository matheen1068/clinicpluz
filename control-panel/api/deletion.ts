import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { S3Client } from '@aws-sdk/client-s3';
import { deleteClinic, markDeletionFailed } from './src/deletion.js';

const required = (name: string): string => { const value = process.env[name]; if (!value) throw new Error(`Missing ${name}`); return value; };
const clients = { dynamo: new DynamoDBClient({}), cognito: new CognitoIdentityProviderClient({}), s3: new S3Client({}) };

/** Invoked only by the control panel API after an operator confirms. */
export async function handler(event: { slug?: unknown }): Promise<void> {
  const slug = typeof event?.slug === 'string' ? event.slug : '';
  const authTable = required('AUTH_TABLE');
  try {
    const result = await deleteClinic(slug, clients, { authTable, clinicalTable: required('CLINICAL_TABLE'),
      logoBucket: required('LOGO_BUCKET'), userPoolId: required('STAFF_USER_POOL_ID') });
    console.log(JSON.stringify({ event: 'clinic_deleted', slug, ...result }));
  } catch (error) {
    // Error names only: messages from AWS can repeat record keys.
    console.error(JSON.stringify({ event: 'clinic_delete_failed', slug, reason: error instanceof Error ? error.name : 'unknown' }));
    if (/^[a-z0-9-]{1,63}$/.test(slug)) await markDeletionFailed(slug, clients.dynamo, authTable);
  }
}
