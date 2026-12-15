import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presign, objectKey, toS3Config } from './s3';

const cfg = {
  region: 'ap-south-1', bucket: 'crm-docs',
  accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret/key+example',
};

test('a presigned URL carries every field the signature covers', () => {
  const u = new URL(presign(cfg, 'GET', 'orgs/a/leads/b/file.pdf'));
  assert.equal(u.host, 'crm-docs.s3.ap-south-1.amazonaws.com');
  assert.equal(u.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.match(u.searchParams.get('X-Amz-Credential') ?? '', /AKIAEXAMPLE\/\d{8}\/ap-south-1\/s3\/aws4_request/);
  assert.match(u.searchParams.get('X-Amz-Signature') ?? '', /^[0-9a-f]{64}$/);
});

test('the expiry is clamped to something a link can survive but not outlive', () => {
  assert.equal(new URL(presign(cfg, 'GET', 'k', { expiresIn: 5 })).searchParams.get('X-Amz-Expires'), '30');
  assert.equal(new URL(presign(cfg, 'GET', 'k', { expiresIn: 99999 })).searchParams.get('X-Amz-Expires'), '3600');
});

test('a custom endpoint puts the bucket in the path rather than the host', () => {
  const u = new URL(presign({ ...cfg, endpoint: 'https://x.r2.cloudflarestorage.com' }, 'GET', 'a/b.pdf'));
  assert.equal(u.host, 'x.r2.cloudflarestorage.com');
  assert.equal(u.pathname, '/crm-docs/a/b.pdf');
});

test('the signature changes with the method, so a read link cannot be used to write', () => {
  const g = new URL(presign(cfg, 'GET', 'k')).searchParams.get('X-Amz-Signature');
  const p = new URL(presign(cfg, 'PUT', 'k')).searchParams.get('X-Amz-Signature');
  assert.notEqual(g, p);
});

test('the download name is carried and quotes in it cannot break out of the header', () => {
  const u = new URL(presign(cfg, 'GET', 'k', { downloadName: 'Mark "sheet"\r\n.pdf' }));
  const d = u.searchParams.get('response-content-disposition') ?? '';
  assert.match(d, /^attachment; filename="/);
  assert.ok(!d.includes('"sheet"'), d);
  assert.ok(!/[\r\n]/.test(d));
});

test('the object key contains nothing the uploader chose but the extension', () => {
  const k = objectKey('org-1', 'lead-2', '../../etc/passwd; rm -rf /.PDF');
  assert.match(k, /^orgs\/org-1\/leads\/lead-2\/[0-9a-f-]{36}\.pdf$/);
  assert.ok(!k.includes('..'));
  assert.ok(!k.includes('passwd'));
});

test('a name with no extension still yields a usable key', () => {
  assert.match(objectKey('o', 'l', 'scan'), /^orgs\/o\/leads\/l\/[0-9a-f-]{36}$/);
});

test('incomplete credentials are refused rather than half-used', () => {
  assert.equal(toS3Config({ region: 'ap-south-1', bucket: 'b' }), null);
  assert.ok(toS3Config({
    region: 'ap-south-1', bucket: 'b', access_key_id: 'k', secret_access_key: 's',
  }));
});
