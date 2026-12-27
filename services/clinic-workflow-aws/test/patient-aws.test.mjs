import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const dynamoStub = `
  export class DynamoDBClient {}
  export class GetItemCommand { constructor(input) { this.input = input; } }
  export class QueryCommand { constructor(input) { this.input = input; } }
  export class TransactWriteItemsCommand { constructor(input) { this.input = input; } }
`;
const cognitoStub = `
  export class CognitoIdentityProviderClient {}
  export class AdminGetUserCommand { constructor(input) { this.input = input; } }
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@aws-sdk/client-dynamodb') {
      return { url: `data:text/javascript,${encodeURIComponent(dynamoStub)}`, shortCircuit: true };
    }
    if (specifier === '@aws-sdk/client-cognito-identity-provider') {
      return { url: `data:text/javascript,${encodeURIComponent(cognitoStub)}`, shortCircuit: true };
    }
    if (specifier === './history.js' && context.parentURL?.endsWith('/src/aws.ts')) {
      return nextResolve('./history.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const { DynamoWorkflowStore } = await import('../src/aws.ts');
const key = (pk, sk) => `${pk}\u0000${sk}`;

function memoryClient() {
  const rows = new Map();
  const transactions = [];
  return {
    rows, transactions,
    async send(command) {
      const input = command.input;
      if (input.TransactItems) {
        transactions.push(input.TransactItems);
        for (const entry of input.TransactItems) {
          if (entry.ConditionCheck) {
            const { pk, sk } = entry.ConditionCheck.Key;
            const existing = rows.get(key(pk.S, sk.S));
            if (!existing || existing.phone?.S !== entry.ConditionCheck.ExpressionAttributeValues[':phone'].S) {
              throw new Error('Condition check failed');
            }
          }
          if (entry.Put && rows.has(key(entry.Put.Item.pk.S, entry.Put.Item.sk.S))) {
            throw new Error('Conditional put failed');
          }
        }
        for (const entry of input.TransactItems) {
          if (entry.Put) rows.set(key(entry.Put.Item.pk.S, entry.Put.Item.sk.S), entry.Put.Item);
        }
        return {};
      }
      if (input.Key) return { Item: rows.get(key(input.Key.pk.S, input.Key.sk.S)) };
      if (input.KeyConditionExpression) {
        const pk = input.ExpressionAttributeValues[':pk'].S;
        const prefix = input.ExpressionAttributeValues[':prefix'].S;
        return { Items: [...rows.values()].filter((row) => row.pk.S === pk && row.sk.S.startsWith(prefix))
          .sort((a, b) => a.sk.S.localeCompare(b.sk.S)).slice(0, input.Limit) };
      }
      throw new Error('Unexpected command');
    },
  };
}

test('Dynamo stores same-phone patients under distinct canonical and search keys, with atomic contact validation', async () => {
  const client = memoryClient();
  const store = new DynamoWorkflowStore(client, 'clinical-staging');
  const base = { phone: '+91 98765 43210', ageYears: 38, sex: 'female',
    registeredAt: '2026-10-19T09:00:00.000Z' };
  const parent = { ...base, id: 'parent-1', fullName: 'Demo Parent', email: 'parent@example.test', contactPatientId: null };
  const child = { ...base, id: 'child-2', fullName: 'Demo Child', ageYears: 8,
    email: null, contactPatientId: parent.id };
  await store.createPatient('goodwell', parent, 'demo parent', '919876543210', 'staff-1', null);
  await store.createPatient('goodwell', child, 'demo child', '919876543210', 'staff-1', parent);
  assert.equal(client.transactions[0].length, 4);
  assert.equal(client.transactions[1].length, 5);
  assert.equal(client.transactions[1][0].ConditionCheck.Key.pk.S, 'CLINIC#goodwell#PATIENTS');
  assert.equal(client.transactions[1][0].ConditionCheck.Key.sk.S, 'PATIENT#parent-1');
  assert.equal(client.transactions[1][0].ConditionCheck.ExpressionAttributeValues[':phone'].S, parent.phone);
  assert.ok(client.transactions[1].every((entry) => !entry.Put ||
    entry.Put.ConditionExpression === 'attribute_not_exists(pk)'));
  const found = await store.searchPatients('goodwell', 'phone', '9198765');
  assert.deepEqual(found.map((row) => row.id), ['child-2', 'parent-1']);
  assert.equal(found.find((row) => row.id === child.id).contactPatientId, parent.id);
  assert.equal((await store.getPatient('goodwell', child.id)).email, null);
  assert.equal(await store.getPatient('blesswell', child.id), null);
  assert.equal(client.rows.has(key('CLINIC#goodwell#PATIENTS', 'PATIENT#parent-1')), true);
  assert.equal(client.rows.has(key('CLINIC#goodwell#PATIENTS', 'PATIENT#child-2')), true);
  await assert.rejects(store.createPatient('goodwell', parent, 'demo parent', '919876543210', 'staff-1', null));
  assert.equal((await store.getPatient('goodwell', parent.id)).email, parent.email);
  client.rows.get(key('CLINIC#goodwell#PATIENTS', 'PATIENT#parent-1')).phone = { S: '+91 98765 43211' };
  await assert.rejects(store.createPatient('goodwell', { ...child, id: 'child-4' },
    'demo child', '919876543210', 'staff-1', parent));
  assert.equal(await store.getPatient('goodwell', 'child-4'), null);
  const other = { ...child, id: 'child-3' };
  await assert.rejects(store.createPatient('blesswell', other, 'demo child', '919876543210', 'staff-1', parent));
  assert.equal(await store.getPatient('blesswell', other.id), null);
});

test('older patient rows without contactPatientId read as unlinked', async () => {
  const client = memoryClient();
  client.rows.set(key('CLINIC#goodwell#PATIENTS', 'PATIENT#legacy-1'), {
    pk: { S: 'CLINIC#goodwell#PATIENTS' }, sk: { S: 'PATIENT#legacy-1' },
    id: { S: 'legacy-1' }, fullName: { S: 'Demo Legacy' }, phone: { S: '+91 98765 43210' },
    ageYears: { N: '38' }, sex: { S: 'female' }, email: { NULL: true },
    registeredAt: { S: '2026-10-01T09:00:00.000Z' },
  });
  const store = new DynamoWorkflowStore(client, 'clinical-staging');
  assert.equal((await store.getPatient('goodwell', 'legacy-1')).contactPatientId, null);
});

test('allergies round-trip through Dynamo as a list; legacy rows and unrecorded patients read as not recorded', async () => {
  const client = memoryClient();
  const store = new DynamoWorkflowStore(client, 'clinical-staging');
  const base = { phone: '+91 98765 43210', ageYears: 30, sex: 'male', email: null, contactPatientId: null,
    registeredAt: '2026-11-15T09:00:00.000Z' };
  await store.createPatient('goodwell', { ...base, id: 'a-1', fullName: 'Demo Allergic', allergies: ['Penicillin', 'Peanut oil'] },
    'demo allergic', '919876543210', 'staff-1', null);
  await store.createPatient('goodwell', { ...base, id: 'a-2', fullName: 'Demo None', allergies: [] },
    'demo none', '919876543211', 'staff-1', null);
  await store.createPatient('goodwell', { ...base, id: 'a-3', fullName: 'Demo Unrecorded' },
    'demo unrecorded', '919876543212', 'staff-1', null);
  assert.deepEqual((await store.getPatient('goodwell', 'a-1')).allergies, ['Penicillin', 'Peanut oil']);
  // An empty list is stored as an empty L value only if truthy; [] is truthy so it round-trips as none known.
  assert.deepEqual((await store.getPatient('goodwell', 'a-2')).allergies, []);
  assert.equal((await store.getPatient('goodwell', 'a-3')).allergies, undefined);
});

test('allergy update changes the patient and both search copies in one guarded transaction', async () => {
  const sent = [];
  const store = new DynamoWorkflowStore({ async send(command) { sent.push(command.input); return {}; } }, 'clinical-staging');
  const value = { id: 'p-1', fullName: 'Demo Parent', phone: '+91 98765 43210', allergies: null };
  assert.equal(await store.updatePatientAllergies('goodwell', value, ['Latex'], 'demo parent', '919876543210', 'staff-1', '2026-12-28T00:00:00.000Z'), true);
  const [a, b, c, audit] = sent[0].TransactItems;
  assert.deepEqual([a, b, c].map((row) => `${row.Update.Key.pk.S}|${row.Update.Key.sk.S}`), [
    'CLINIC#goodwell#PATIENTS|PATIENT#p-1', 'CLINIC#goodwell#PATIENT_NAME|demo parent#p-1', 'CLINIC#goodwell#PATIENT_PHONE|919876543210#p-1']);
  assert.match(a.Update.ConditionExpression, /attribute_not_exists\(#allergies\)/);
  assert.equal(JSON.stringify(audit).includes('Latex'), false);
  await store.updatePatientAllergies('goodwell', { ...value, allergies: [] }, ['Latex'], 'demo parent', '919876543210', 'staff-1', '2026-12-28T00:00:00.000Z');
  assert.deepEqual(sent[1].TransactItems[0].Update.ExpressionAttributeValues[':before'], { L: [] });
  const conflict = new DynamoWorkflowStore({ async send() {
    throw Object.assign(new Error('x'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] });
  } }, 'clinical-staging');
  assert.equal(await conflict.updatePatientAllergies('goodwell', value, [], 'demo parent', '919876543210', 'staff-1', '2026-12-28T00:00:00.000Z'), false);
});

test('doctor rows are created once and details are revision-guarded', async () => {
  const sent = [];
  const store = new DynamoWorkflowStore({ async send(command) { sent.push(command.input); return {}; } }, 'clinical-staging');
  await store.createDoctor('goodwell', { id: 'dr-1', displayName: 'Dr Demo', active: true, staffSub: 'sub-1' }, 'admin', '2026-12-28T00:00:00.000Z');
  assert.equal(sent[0].TransactItems[0].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.equal(sent[0].TransactItems[0].Put.Item.sk.S, 'DOCTOR#dr-1');
  const details = { qualifications: 'MBBS', specialization: '', registrationNumber: '1', registrationCouncil: '' };
  await store.saveDoctorDetails('goodwell', 'dr-1', details, 0, 'admin', '2026-12-28T00:00:00.000Z');
  await store.saveDoctorDetails('goodwell', 'dr-1', details, 4, 'admin', '2026-12-28T00:00:00.000Z');
  assert.match(sent[1].TransactItems[0].Update.ConditionExpression, /attribute_not_exists\(detailsRevision\)/);
  assert.deepEqual(sent[2].TransactItems[0].Update.ExpressionAttributeValues[':expected'], { N: '4' });
});

test('clinic hours round-trip through storage and never overwrite a newer save', async () => {
  let row; let last;
  const store = new DynamoWorkflowStore({ async send(command) {
    if (command.input.TransactItems) { last = command.input.TransactItems[0].Put; row = last.Item; return {}; }
    return { Item: row };
  } }, 'clinical-staging');
  const value = { timezone: 'Asia/Kolkata', slotMinutes: 30, openMinute: 600, closeMinute: 1260, revision: 1,
    sessions: [{ openMinute: 600, closeMinute: 780 }, { openMinute: 1020, closeMinute: 1260 }], closedWeekdays: [0] };
  assert.equal(await store.getSchedule('new-clinic'), null);
  await store.saveSchedule('new-clinic', value, 0, 'admin', '2026-12-28T00:00:00.000Z');
  assert.equal(last.ConditionExpression, 'attribute_not_exists(#revision)');
  assert.deepEqual(await store.getSchedule('new-clinic'), value);
  await store.saveSchedule('new-clinic', value, 3, 'admin', '2026-12-28T00:00:00.000Z');
  assert.deepEqual(last.ExpressionAttributeValues, { ':expected': { N: '3' } });
});
