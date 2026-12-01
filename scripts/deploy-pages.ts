import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const projectName = 'network-baseline-config';
const productionBranch = 'main';
// Read only the intended public origin. The deployed bindings remain dashboard-managed.
const sourcePath = join(root, 'wrangler.jsonc');
const config = ts.parseConfigFileTextToJson(sourcePath, readFileSync(sourcePath, 'utf8'));
const origin: string = config.config?.vars?.ASSISTANT_APP_ORIGIN;
if (config.error || config.config?.name !== projectName || typeof origin !== 'string' || new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin) {
  throw new Error('Kiểm tra tên project và ASSISTANT_APP_ORIGIN trong wrangler.jsonc.');
}
const projectPath = '/pages/projects/' + projectName;
const migration = join(root, 'migrations', '0001_assistant_rate_limits.sql');
type EnvVar = { type: string; value?: string };
type Project = {
  name: string; production_branch: string;
  deployment_configs?: { production?: { env_vars?: Record<string, EnvVar>; d1_databases?: Record<string, { id?: string }> } };
  canonical_deployment?: { environment?: string; latest_stage?: { name?: string; status?: string };
    deployment_trigger?: { metadata?: { branch?: string; commit_hash?: string } } };
};

function createApi(account: string, token: string, request: typeof fetch) {
  return async function api<T>(path: string, payload?: unknown): Promise<T> {
    const response = await request('https://api.cloudflare.com/client/v4/accounts/' + account + path, {
      method: payload === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    // Cloudflare response bodies can contain production variables or secret metadata.
    if (!response.ok) throw new Error('Cloudflare API (' + path.split('/')[1] + ') trả HTTP ' + response.status + '.');
    const envelope = await response.json() as { success: boolean; result: T };
    if (envelope.success !== true || envelope.result == null) throw new Error('Cloudflare từ chối yêu cầu ' + path.split('/')[1] + '.');
    return envelope.result;
  };
}

async function checkLogin(issuer: URL, aud: string, request: typeof fetch) {
  const response = await request(origin + '/', { redirect: 'manual', headers: { Accept: 'text/html', 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000) });
  const location = response.headers.get('location');
  await response.body?.cancel();
  if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
    throw new Error('Khách chưa đăng nhập chưa nhận được chuyển hướng tới Cloudflare Access tại ' + origin + '.');
  }
  const login = new URL(location, origin);
  const expectedHost = login.origin === issuer.origin || login.origin === origin;
  const audience = login.searchParams.get('kid');
  if (!expectedHost || login.username || login.password || !/^\/cdn-cgi\/access\/login(?:\/|$)/.test(login.pathname) || (audience && audience !== aud)) {
    throw new Error('Chuyển hướng đăng nhập không khớp Cloudflare Access application đã khai báo.');
  }
}

async function preflight(api: ReturnType<typeof createApi>, request: typeof fetch) {
  const hostname = new URL(origin).hostname;
  const project = await api<Project>(projectPath);
  if (project.name !== projectName || project.production_branch !== productionBranch) {
    throw new Error('Cấu hình project Pages hoặc production branch không khớp với dự án.');
  }
  const domain = await api<{ name: string; status: string }>(projectPath + '/domains/' + hostname);
  if (domain.name !== hostname || domain.status !== 'active') throw new Error('Custom domain ' + hostname + ' chưa active trên Pages project này.');
  const config = project.deployment_configs?.production;
  const vars = config?.env_vars ?? {};
  function plain(name: string) {
    const value = vars[name];
    if (value?.type !== 'plain_text' || !value.value?.trim()) throw new Error('Cần đặt biến Production ' + name + ' trong Pages.');
    return value.value.trim();
  }
  if (plain('ASSISTANT_APP_ORIGIN') !== origin) throw new Error('ASSISTANT_APP_ORIGIN chưa khớp domain production.');
  const teamDomain = plain('ACCESS_TEAM_DOMAIN');
  const issuer = new URL(teamDomain.startsWith('https://') ? teamDomain : 'https://' + teamDomain);
  if (!/^[-a-z0-9]+\.cloudflareaccess\.com$/i.test(issuer.hostname) || issuer.href !== issuer.origin + '/' || issuer.port) {
    throw new Error('ACCESS_TEAM_DOMAIN cần trỏ tới team Cloudflare Access.');
  }
  const aud = plain('ACCESS_AUD');
  if (!/^[0-9a-f]{64}$/i.test(aud)) throw new Error('ACCESS_AUD chưa phải Application Audience tag hợp lệ.');
  if (vars.DEEPSEEK_API_KEY?.type !== 'secret_text') throw new Error('Cần thêm secret DEEPSEEK_API_KEY trong Pages Production.');
  const db = config?.d1_databases?.ASSISTANT_LIMIT_DB?.id;
  if (!db || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(db)) throw new Error('Thiếu D1 binding ASSISTANT_LIMIT_DB hợp lệ trong Pages Production.');
  if ((await api<{ uuid: string }>('/d1/database/' + db)).uuid !== db) throw new Error('D1 binding không trỏ tới database của tài khoản đang triển khai.');
  await checkLogin(issuer, aud, request);
  return { db, issuer, aud };
}

function sourceCommit() {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', '--verify', 'HEAD');
  if (git('status', '--porcelain') || (git('branch', '--show-current') !== productionBranch && commit !== git('rev-parse', 'origin/main'))) {
    throw new Error('Hãy triển khai từ bản đã commit trên main hoặc từ bản checkout của origin/main.');
  }
  return commit;
}

function build() {
  const commit = sourceCommit();
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Chạy npm run deploy:pages để build và triển khai.');
  execFileSync(process.execPath, [npmCli, 'run', 'build'], { cwd: root, stdio: 'inherit' });
  if (sourceCommit() !== commit) throw new Error('Mã nguồn đã đổi trong khi build.');
  return commit;
}

async function upload(commit: string, account: string, token: string) {
  // A configuration file in Wrangler's working directory or its ancestors opts the
  // deployment into file-managed settings. Keep production bindings dashboard-managed.
  const stage = await mkdtemp(join(tmpdir(), 'network-config-pages-'));
  try {
    for (let dir = resolve(stage); ; dir = dirname(dir)) {
      if (['wrangler.toml', 'wrangler.json', 'wrangler.jsonc', '.wrangler/deploy/config.json'].some(name => existsSync(join(dir, name)))) {
        throw new Error('Thư mục triển khai tạm nằm dưới cấu hình Wrangler khác. Đặt TMPDIR ngoài project.');
      }
      if (dirname(dir) === dir) break;
    }
    const assets = join(stage, 'dist');
    await mkdir(assets);
    for (const name of ['index.html', '_headers', '_routes.json', '_worker.js']) await copyFile(join(root, 'dist', name), join(assets, name));
    const cli = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    execFileSync(process.execPath, [cli, 'pages', 'deploy', 'dist', '--project-name', projectName, '--branch', productionBranch,
      '--commit-hash', commit, '--commit-dirty=false', '--no-bundle'], {
      cwd: stage, env: { ...process.env, CI: 'true', CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
        CLOUDFLARE_API_KEY: '', CF_API_KEY: '', CLOUDFLARE_EMAIL: '', CF_EMAIL: '',
        CLOUDFLARE_API_BASE_URL: 'https://api.cloudflare.com/client/v4', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'inherit', 'inherit'],
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

type Runtime = { request: typeof fetch; build: typeof build; upload: typeof upload };
const runtime: Runtime = { request: fetch, build, upload };
export async function deployPages(checkOnly: boolean, env: NodeJS.ProcessEnv = process.env, run: Runtime = runtime) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!account || !/^[a-f0-9]{32}$/i.test(account) || !token?.trim()) throw new Error('Cần CLOUDFLARE_ACCOUNT_ID và CLOUDFLARE_API_TOKEN cho đúng tài khoản Cloudflare.');
  const api = createApi(account, token, run.request);
  const { db, issuer, aud } = await preflight(api, run.request);
  if (checkOnly) return 'Đã xác minh Pages production, custom domain, chuyển hướng đăng nhập, khai báo secret và D1 binding.';
  const commit = run.build();
  const sql = await readFile(migration, 'utf8');
  const results = await api<{ success: boolean }[]>('/d1/database/' + db + '/query', { sql });
  if (!Array.isArray(results) || !results.length || results.some(row => !row.success)) throw new Error('Không áp dụng được schema D1.');
  await run.upload(commit, account, token);
  for (let attempt = 0; attempt < 6; attempt++) {
    const deployment = (await api<Project>(projectPath)).canonical_deployment;
    const metadata = deployment?.deployment_trigger?.metadata;
    if (deployment?.environment === 'production' && deployment.latest_stage?.name === 'deploy' && deployment.latest_stage.status === 'success'
        && metadata?.branch === productionBranch && metadata.commit_hash === commit) {
      await checkLogin(issuer, aud, run.request);
      return 'Pages production đang phục vụ commit ' + commit + ' sau Cloudflare Access.';
    }
    if (attempt < 5) await delay(2000);
  }
  throw new Error('Đã gửi bản build, nhưng chưa xác minh được commit đang phục vụ trên Pages Production.');
}

const usage = [
  'npm run deploy:pages -- --check   Kiểm tra project, domain, đăng nhập, biến và binding Production (chỉ đọc).',
  'npm run deploy:pages              Build, áp dụng schema vào D1 đã gắn, tải bản build lên Pages và đối chiếu commit.',
  'Cần CLOUDFLARE_ACCOUNT_ID và CLOUDFLARE_API_TOKEN trong môi trường chạy. Giữ khóa DeepSeek trong Pages Secrets.',
].join('\n');

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) console.log(usage);
    else if (!args.length || (args.length === 1 && args[0] === '--check')) console.log(await deployPages(args[0] === '--check'));
    else throw new Error(usage);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Triển khai Pages thất bại.');
    process.exitCode = 1;
  }
}
