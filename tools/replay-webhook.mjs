/**
 * Replays a GitHub pull_request webhook against a local instance.
 *
 * Separates two failures that look identical from GitHub's side: the delivery never reaching
 * the application, and the application rejecting or ignoring it. Signing locally removes the
 * tunnel, the subscription settings and GitHub's retry behavior from the picture.
 *
 * The body is hashed exactly as sent, and a leading BOM is stripped: a BOM would be part of
 * the payload but not of GitHub's signature, producing a mismatch that looks like a wrong secret.
 *
 * Usage: node tools/replay-webhook.mjs [payloadFile] [url]
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const payloadPath = process.argv[2] ?? 'tools/pr-payload.json';
const url = process.argv[3] ?? 'http://localhost:3000/webhook/github';

const env = readFileSync('.env', 'utf8');
const secret = /^WEBHOOK_SECRET=(.*)$/m.exec(env)?.[1]?.trim().replace(/^["']|["']$/g, '');

if (!secret) {
  console.error('WEBHOOK_SECRET not found in .env');
  process.exit(1);
}

const body = readFileSync(payloadPath, 'utf8').replace(/^\uFEFF/, '');
const payload = JSON.parse(body);

console.log('action:', payload.action);
console.log('pr:', payload.pull_request?.number, payload.repository?.full_name);
console.log('base:', payload.pull_request?.base?.sha?.slice(0, 7));
console.log('head:', payload.pull_request?.head?.sha?.slice(0, 7));

const signature = 'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex');

const res = await fetch(url, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-github-event': 'pull_request',
    'x-hub-signature-256': signature,
  },
  body,
});

console.log('---');
console.log(res.status, await res.text());
