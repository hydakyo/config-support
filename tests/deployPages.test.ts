import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { deployPages } from '../scripts/deploy-pages.ts';

const file = new URL('../wrangler.jsonc', import.meta.url);
const origin = ts.parseConfigFileTextToJson(file.pathname, readFileSync(file, 'utf8')).config.vars.ASSISTANT_APP_ORIGIN as string;
const host = new URL(origin).hostname;
const team = 'https://test-team.cloudflareaccess.com';
const aud = 'a'.repeat(64);
const commit = 'b'.repeat(40);
const account = 'c'.repeat(32);
const db = '01234567-89ab-cdef-0123-456789abcdef';
const env = { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: 'test-cloudflare-token' };

function fixture() {
  const calls: string[] = [];
  const settings = {
    db, branch: 'main', domainStatus: 'active', deepseekType: 'secret_text', canonical: origin,
    redirect: team + '/cdn-cgi/access/login/' + host + '?kid=' + aud, migrationSuccess: true,
  };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push((init?.method ?? 'GET') + ' ' + url.pathname);
    if (url.origin === origin) {
      assert.equal(new Headers(init?.headers).get('Authorization'), null);
      assert.equal(init?.redirect, 'manual');
      return settings.redirect ? Response.redirect(settings.redirect, 302) : new Response('public app');
    }
    assert.equal(url.origin, 'https://api.cloudflare.com');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + env.CLOUDFLARE_API_TOKEN);
    assert.ok(url.pathname.startsWith('/client/v4/accounts/' + account + '/'));
    const ok = (result: unknown) => Response.json({ success: true, result });
    if (url.pathname.endsWith('/pages/projects/network-baseline-config')) {
      return ok({
        name: 'network-baseline-config', production_branch: settings.branch,
        deployment_configs: { production: { d1_databases: { ASSISTANT_LIMIT_DB: { id: settings.db } }, env_vars: {
          ASSISTANT_APP_ORIGIN: { type: 'plain_text', value: settings.canonical },
          ACCESS_TEAM_DOMAIN: { type: 'plain_text', value: team },
          ACCESS_AUD: { type: 'plain_text', value: aud },
          DEEPSEEK_API_KEY: { type: settings.deepseekType },
        } } },
        canonical_deployment: { environment: 'production', latest_stage: { name: 'deploy', status: 'success' },
          deployment_trigger: { metadata: { branch: 'main', commit_hash: commit } } },
      });
    }
    if (url.pathname.endsWith('/domains/' + host)) return ok({ name: host, status: settings.domainStatus });
    if (url.pathname.endsWith('/d1/database/' + db)) return ok({ uuid: db });
    if (url.pathname.endsWith('/d1/database/' + db + '/query')) {
      assert.equal(init?.method, 'POST');
      const { sql } = JSON.parse(String(init?.body));
      assert.match(sql, /CREATE TABLE IF NOT EXISTS assistant_turns/);
      assert.match(sql, /CREATE TRIGGER IF NOT EXISTS/);
      return ok([{ success: settings.migrationSuccess }]);
    }
    assert.fail('Unexpected test request');
  };
  const run = {
    request,
    build: () => { calls.push('BUILD'); return commit; },
    upload: async (sha: string, accountId: string, token: string) => {
      assert.equal(sha, commit);
      assert.equal(accountId, account);
      assert.equal(token, env.CLOUDFLARE_API_TOKEN);
      calls.push('UPLOAD');
    },
  };
  return { settings, calls, run };
}

test('production preflight checks the actual project, D1 binding and anonymous Access challenge without mutation', async () => {
  const { calls, run } = fixture();
  assert.match(await deployPages(true, env, run), /D1 binding/);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.startsWith('GET ')));
});

test('missing prerequisites and incorrect login targets prevent both migration and upload', async () => {
  for (const changed of [
    { db: 'wrong' }, { branch: 'preview' }, { domainStatus: 'pending' }, { canonical: 'https://old.example' },
    { deepseekType: 'plain_text' }, { redirect: '' }, { redirect: team + '/home' },
    { redirect: 'https://other.cloudflareaccess.com/cdn-cgi/access/login/' },
    { redirect: team + '/cdn-cgi/access/login/' + host + '?kid=another-app' },
  ]) {
    const { calls, settings, run } = fixture();
    Object.assign(settings, changed);
    await assert.rejects(deployPages(false, env, run));
    assert.ok(calls.every(call => call.startsWith('GET ')), JSON.stringify(changed));
  }
});

test('failed schema application stops before upload, successful deploy checks production commit and login again', async () => {
  const failed = fixture();
  failed.settings.migrationSuccess = false;
  await assert.rejects(deployPages(false, env, failed.run), /schema D1/);
  assert.equal(failed.calls.includes('UPLOAD'), false);
  const { calls, run } = fixture();
  assert.match(await deployPages(false, env, run), new RegExp(commit));
  const built = calls.indexOf('BUILD');
  assert.match(calls[built + 1], /POST .*\/query$/);
  assert.equal(calls[built + 2], 'UPLOAD');
  assert.match(calls[built + 3], /GET .*\/pages\/projects\/network-baseline-config$/);
  assert.equal(calls.at(-1), 'GET /');
});
