import { test, expect } from '@playwright/test';
import fs from 'node:fs';
const collection = JSON.parse(fs.readFileSync(new URL('../fixtures/orders.freeman.json', import.meta.url)));

async function setup(page, initial = collection, { openCollection = true } = {}) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((source) => {
    window.__saved = []; window.__sent = []; window.__slow = false; window.__respondMissing = false;
    window.__envs = {}; window.__secrets = {}; window.__exports = []; window.__resolutions = 0; window.__denyDiscard = false; window.__keychainFailure = false;
    window.__aiSettings = { serverUrl: 'http://127.0.0.1:11434', model: '', timeoutSeconds: 120 }; window.__aiCalls = []; window.__chatCalls = []; window.__modelCalls = []; window.__aiSlow = false;
    const pending = new Map();
    const enabled = (row) => !row.disabled && row.enabled !== false;
    function effective(environment) {
      const chain = [], seen = new Set(environment['x-freeman']?.environmentId ? [environment['x-freeman'].environmentId] : []);
      let current = environment;
      while (current) {
        if (current['x-freeman']?.unresolvedParent) throw `Link imported parent environment ${current['x-freeman'].unresolvedParent}`;
        const id = current['x-freeman']?.parentId; if (!id) break;
        if (seen.has(id)) throw 'Environment inheritance contains a cycle';
        seen.add(id); current = window.__envs[id]; if (!current) throw 'Parent environment could not be loaded';
        chain.push([id, current]);
      }
      const inherited = new Map();
      for (const [id, parent] of chain.reverse()) for (const row of parent.values.filter(enabled)) inherited.set(row.key, { row: structuredClone(row), environmentId: id, environmentName: parent.name, overridden: environment.values.some((own) => enabled(own) && own.key === row.key) });
      return { inherited: [...inherited.values()], values: [...[...inherited.values()].filter((entry) => !entry.overridden).map((entry) => entry.row), ...structuredClone(environment.values)] };
    }
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args) => {
        if (command === 'plugin:dialog|open') return window.__openPath ?? '/test/orders.freeman.json';
        if (command === 'plugin:dialog|save') return '/test/export.json';
        if (command === 'plugin:dialog|message') return window.__denyDiscard ? 'Cancel' : 'Ok';
        if (command === 'load_ai_settings') return structuredClone(window.__aiSettings);
        if (command === 'save_ai_settings') { window.__aiSettings = structuredClone(args.settings); return; }
        if (command === 'ollama_models') { window.__modelCalls.push(args); return ['local-chat:latest', 'other-chat:latest']; }
        if (command === 'chat_ai') {
          window.__chatCalls.push(structuredClone(args));
          if (window.__chatFailure) throw window.__chatFailure;
          if (window.__chatSlow) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 10000); pending.set(args.id, () => { clearTimeout(timer); reject('Cancelled'); }); });
          pending.delete(args.id);
          return structuredClone(window.__chatReply ?? { message: 'Review this proposed order test before running it.', plan: { name: 'Chat order test', workflow: 1, steps: [] } });
        }
        if (command === 'explain_ai_run') {
          window.__aiCalls.push(structuredClone(args));
          if (window.__aiFailure) throw window.__aiFailure;
          if (window.__aiSlow) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 10000); pending.set(args.id, () => { clearTimeout(timer); reject('Cancelled'); }); });
          pending.delete(args.id); return window.__aiText ?? 'Step 1 returned a recorded HTTP response. Inspect the deterministic checks for evidence.';
        }
        if (command === 'list_environments') return Object.entries(window.__envs).map(([id, env]) => ({ id, name: env.name, variables: env.values.length, parentId: env['x-freeman']?.parentId }));
        if (command === 'preview_environment') return effective(args.environment);
        if (command === 'load_saved_environment') return structuredClone(window.__envs[args.id]);
        if (command === 'load_environment') { if (window.__importError) throw window.__importError; return structuredClone(window.__importEnv ?? { name: 'Imported', values: [], future: { keep: true } }); }
        if (command === 'save_environment') {
          const id = args.id || crypto.randomUUID(), environment = structuredClone(args.environment);
          environment['x-freeman'] = { version: 1, ...environment['x-freeman'], environmentId: id };
          effective(environment);
          for (const row of environment.values) if (row.type === 'secret') {
            if (!row.value && !row['x-freeman-secret']) { row.value = ''; continue; }
            const reference = row['x-freeman-secret'] || `env:${id}:${crypto.randomUUID()}`;
            if (row.value) window.__secrets[reference] = row.value;
            row.value = ''; row['x-freeman-secret'] = reference;
          }
          window.__envs[id] = environment;
          return { id, environment, warnings: [] };
        }
        if (command === 'delete_environment') { if (Object.values(window.__envs).some((env) => env['x-freeman']?.parentId === args.id)) throw 'Cannot delete this parent environment. Detach or reparent children first.'; delete window.__envs[args.id]; return []; }
        if (command === 'export_environment') {
          const environment = structuredClone(args.environment);
          environment.values = effective(environment).values;
          if (environment['x-freeman']) { delete environment['x-freeman'].parentId; delete environment['x-freeman'].environmentId; }
          for (const row of environment.values) if (row.type === 'secret') { row.value = ''; delete row['x-freeman-secret']; }
          window.__exports.push(environment); return;
        }
        if (command === 'resolve_environment' || command === 'resolve_environment_document') {
          window.__resolutions++;
          const rows = command === 'resolve_environment_document' ? effective(args.environment).values : args.rows;
          return rows.map((row) => {
            if (row.type !== 'secret' || row.disabled || row.enabled === false) return row;
            if (window.__keychainFailure) throw 'OS keychain is locked';
            const text = row.value || window.__secrets[row['x-freeman-secret']];
            if (!text) throw `Secret variable ${row.key} has no value`;
            const kind = row['x-freeman-valueType'] ?? 'string';
            return { ...row, value: kind === 'string' ? text : JSON.parse(text) };
          });
        }
        if (command === 'load_collection') return JSON.parse(JSON.stringify(source));
        if (command === 'save_collection' || command === 'export_collection') { window.__saved.push(JSON.parse(JSON.stringify(args))); return; }
        if (command === 'cancel_request') { pending.get(args.id)?.(); return; }
        if (command === 'send_request') {
          window.__sent.push(args.request);
          if (window.__sendFailure) throw window.__sendFailure;
          if (window.__slow) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 10000); pending.set(args.id, () => { clearTimeout(timer); reject('Cancelled'); }); });
          pending.delete(args.id);
          const path = new URL(args.request.url).pathname;
          const created = args.request.method === 'POST' && path === '/orders';
          const value = path === '/login' ? (window.__respondMissing ? {} : { access_token: 'demo-token' }) : path === '/orders' && !created ? [{ id: 4 }] : { id: path.endsWith('/4') ? 4 : 7 };
          return { status: window.__responseStatus ?? (created ? 201 : 200), headers: [['Content-Type', 'application/json']], body: JSON.stringify(value), elapsedMs: 1, size: 10, truncated: false };
        }
        throw new Error(`Unexpected native command ${command}`);
      },
    };
  }, initial);
  await page.goto('/');
  if (openCollection) {
    await page.getByRole('button', { name: 'Open…', exact: true }).click();
    await expect(page.getByLabel('Collection', { exact: true })).toHaveValue(initial.info.name);
  }
  return errors;
}

async function workflow(page, name) { await page.locator('aside').getByRole('button', { name: new RegExp(name) }).click(); }

async function manageEnvironment(page) { if (!await page.getByRole('dialog', { name: 'Environments', exact: true }).isVisible()) await page.getByRole('button', { name: 'Manage environments', exact: true }).click(); }
async function closeEnvironments(page) { if (await page.getByRole('dialog', { name: 'Environments', exact: true }).isVisible()) await page.getByRole('button', { name: 'Close environments', exact: true }).click(); }
async function proposeTest(page, message = 'Test the create and retrieve order workflow') { await page.getByLabel('Message AI', { exact: true }).fill(message); await page.getByRole('button', { name: 'Send message', exact: true }).click(); await expect(page.getByRole('button', { name: 'Review test plan', exact: true })).toBeVisible(); }

async function configureAi(page) {
  await page.getByRole('tab', { name: /^Settings/ }).click();
  await page.getByRole('button', { name: 'Connect / refresh models', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Ollama model', exact: true }).locator('option[value="local-chat:latest"]')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Ollama model', exact: true }).selectOption('local-chat:latest');
  await page.getByRole('button', { name: 'Save AI settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Workspace', exact: true }).click();
}

test('opens a runnable public Postman example from the welcome screen without a local API', async ({ page }) => {
  const errors = await setup(page, collection, { openCollection: false });
  await page.getByRole('button', { name: 'Open runnable public example' }).click();
  await expect(page.getByLabel('Collection', { exact: true })).toHaveValue('DummyJSON — Public API');
  await expect(page.getByRole('combobox', { name: 'Active environment', exact: true })).toHaveValue('');
  await expect(page.getByRole('combobox', { name: 'Active environment', exact: true }).locator('option:checked')).toHaveText('Session (unsaved)');
  await expect(page.locator('.environment-summary')).toContainText('1 variable');
  await page.getByRole('button', { name: 'Manage environments' }).click();
  await expect(page.getByLabel('Variable 1 name', { exact: true })).toHaveValue('baseUrl');
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('https://dummyjson.com');
  await page.getByRole('button', { name: 'Close environments', exact: true }).click();
  expect(await page.evaluate(() => window.__sent.length)).toBe(0);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(1);
  expect(await page.evaluate(() => window.__sent[0])).toMatchObject({ method: 'GET', url: 'https://dummyjson.com/test' });
  expect(await page.evaluate(() => window.__resolutions)).toBe(1);
  await configureAi(page);
  await page.getByRole('button', { name: 'Suggest a test workflow using available endpoints' }).click();
  await expect(page.getByLabel('Message AI', { exact: true })).toHaveValue('Suggest a test workflow using available endpoints');
  expect(await page.evaluate(() => window.__sent.length)).toBe(1);
  expect(await page.evaluate(() => window.__chatCalls.length)).toBe(0);
  expect(errors).toEqual([]);
});

test('initializes the session base_url from any loaded collection instead of a sample-specific value', async ({ page }) => {
  const initial = structuredClone(collection);
  initial.variable.find((row) => row.key === 'baseUrl').key = 'base_url';
  initial.item[0].request.url = '{{base_url}}/login';
  const errors = await setup(page, initial);
  await expect(page.locator('.environment-summary')).toContainText('1 variable');
  await page.getByRole('button', { name: 'Manage environments' }).click();
  await expect(page.getByLabel('Variable 1 name', { exact: true })).toHaveValue('base_url');
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('http://127.0.0.1:3001');
  await page.getByRole('button', { name: 'Close environments', exact: true }).click();
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(1);
  expect(await page.evaluate(() => window.__sent[0].url)).toBe('http://127.0.0.1:3001/login');
  expect(errors).toEqual([]);
});

test('keeps global AI settings separate and places the assistant beside the default Body view', async ({ page }, testInfo) => {
  const initial = structuredClone(collection);
  initial.variable.push({ key: 'token', value: 'demo-token' });
  const errors = await setup(page, initial, { openCollection: false });
  await configureAi(page);
  await page.getByRole('tab', { name: /^Settings/ }).click();
  await expect(page.getByLabel('Ollama server', { exact: true })).toHaveValue('http://127.0.0.1:11434');
  await expect(page.getByText('AGPL-3.0-or-later. This software comes without warranty.', { exact: false })).toBeVisible();
  await page.getByText('View AGPL license', { exact: true }).click();
  await expect(page.getByText('GNU AFFERO GENERAL PUBLIC LICENSE', { exact: false })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('shared-settings.png') });
  await page.getByRole('tab', { name: 'Workspace', exact: true }).click();
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await expect(page.getByRole('textbox', { name: 'Request body', exact: true })).toHaveValue('{"product":"demo"}');
  await expect(page.getByRole('button', { name: 'Body', exact: true })).toHaveClass(/active/);
  const assistant = page.getByRole('complementary', { name: 'AI assistant', exact: true });
  await expect(assistant).toBeVisible();
  expect(await assistant.locator('input, select').count()).toBe(0);
  await expect(page.getByLabel('Ollama server', { exact: true })).toBeHidden();
  const center = await page.locator('.request-workspace').boundingBox();
  const right = await assistant.boundingBox();
  expect(right.x).toBeGreaterThanOrEqual(center.x + center.width - 1);
  const composer = await assistant.locator('.assistant-composer').boundingBox();
  expect(composer.y + composer.height).toBeLessThanOrEqual(page.viewportSize().height + 1);
  await expect(page.getByRole('button', { name: 'Run endpoint with AI', exact: true })).toHaveCount(0);
  await page.locator('.request-workspace').evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath('desktop-sidebar.png') });
  expect(errors).toEqual([]);
});

test('preserves endpoint and assistant drafts across Settings and sidebar navigation', async ({ page }) => {
  const errors = await setup(page);
  await configureAi(page);
  await page.getByLabel('Message AI', { exact: true }).fill('Why did this check fail?');
  await page.getByRole('button', { name: 'Close AI sidebar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Toggle AI sidebar', exact: true })).toBeFocused();
  await expect(page.getByRole('complementary', { name: 'AI assistant', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Toggle AI sidebar', exact: true }).click();
  await expect(page.getByLabel('Message AI', { exact: true })).toHaveValue('Why did this check fail?');
  await page.getByRole('button', { name: 'Native request', exact: true }).click();
  await page.getByLabel('Native Postman request', { exact: true }).fill('{invalid draft');
  await page.getByRole('tab', { name: /^Settings/ }).click();
  await expect(page.getByRole('complementary', { name: 'AI assistant', exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption('light');
  await page.getByRole('tab', { name: /^Settings/ }).press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Workspace', exact: true })).toBeFocused();
  await expect(page.getByLabel('Native Postman request', { exact: true })).toHaveValue('{invalid draft');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Message AI', { exact: true })).toHaveValue('Why did this check fail?');
  expect(errors).toEqual([]);
});

test('keeps the editor readable at the desktop default width and opens AI as a right drawer', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 800, height: 700 });
  const errors = await setup(page);
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await expect(page.getByRole('textbox', { name: 'Request body', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Toggle AI sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Toggle AI sidebar', exact: true }).click();
  const box = await page.getByRole('complementary', { name: 'AI assistant', exact: true }).boundingBox();
  expect(box.x + box.width).toBe(800);
  await page.screenshot({ path: testInfo.outputPath('narrow-sidebar.png') });
  await page.getByRole('button', { name: 'Close AI sidebar', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Request body', exact: true })).toHaveValue('{"product":"demo"}');
  expect(errors).toEqual([]);
});

test('chats about a workflow, reviews it without HTTP, then runs only the approved plan', async ({ page }, testInfo) => {
  const errors = await setup(page); await configureAi(page);
  await expect(page.getByRole('button', { name: 'Run endpoint with AI', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Test the Create and retrieve order workflow' }).click();
  await expect(page.getByLabel('Message AI', { exact: true })).toHaveValue('Test the Create and retrieve order workflow');
  expect(await page.evaluate(() => window.__sent.length)).toBe(0);
  await proposeTest(page);
  expect(await page.evaluate(() => window.__sent)).toEqual([]);
  expect(await page.evaluate(() => window.__resolutions)).toBe(0);
  await page.getByRole('button', { name: 'Review test plan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Review test plan', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('chat-plan-review.png') });
  await page.getByRole('button', { name: 'Run reviewed test plan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Get order · passed', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__aiCalls.length)).toBe(1);
  expect(await page.evaluate(() => window.__sent.map((request) => new URL(request.url).pathname))).toEqual(['/login','/orders','/orders/7']);
  expect(JSON.stringify(await page.evaluate(() => window.__chatCalls[0].catalog))).not.toContain('demo-token');
  expect(JSON.stringify(await page.evaluate(() => window.__aiCalls[0].context))).not.toContain('access_token');
  expect(errors).toEqual([]);
});

test('places the environment selector above endpoints and preserves drafts in the full-size manager',async({page},testInfo)=>{
  const errors=await setup(page);
  const selector=page.getByRole('combobox',{name:'Active environment',exact:true});
  const box=await selector.boundingBox(), heading=await page.getByRole('heading',{name:'Endpoints',exact:true}).boundingBox();
  expect(box.y).toBeLessThan(heading.y);
  expect(await page.locator('.request-workspace .environment-switcher').count()).toBe(0);
  await manageEnvironment(page);
  const dialog=page.getByRole('dialog',{name:'Environments',exact:true}); await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox()).width).toBeGreaterThan(800);
  await page.getByRole('button',{name:'+ Add variable',exact:true}).click();
  await page.getByLabel('Variable 1 name',{exact:true}).fill('baseUrl'); await page.getByLabel('Variable 1 value',{exact:true}).fill('https://dummyjson.com');
  await page.screenshot({path:testInfo.outputPath('environment-manager.png')});
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible();
  await manageEnvironment(page); await expect(page.getByLabel('Variable 1 value',{exact:true})).toHaveValue('https://dummyjson.com');
  expect(await page.evaluate(()=>window.__sent)).toEqual([]); expect(errors).toEqual([]);
});

test('maintains a conversation and can propose an endpoint set without altering shared requests', async ({ page }) => {
  const initial=structuredClone(collection); initial.variable.push({key:'token',value:'private-token'});
  const errors=await setup(page,initial); await configureAi(page);
  await page.evaluate(()=>{window.__chatReply={message:'Which endpoints should I test?',plan:null};});
  await page.getByLabel('Message AI',{exact:true}).fill('Help me test orders'); await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.locator('.assistant-content')).toContainText('Which endpoints should I test?');
  await page.evaluate(()=>{window.__chatReply={message:'Two explicit read requests.',plan:{name:'Read orders',workflow:null,steps:[{endpoint:3,bindings:[],checks:[{source:'status',selector:'',operator:'equals',expected:200}]},{endpoint:4,bindings:[{name:'orderId',source:'literal',value:4}],checks:[{source:'body',selector:'/id',operator:'equals',expected:4}]}]}};});
  await proposeTest(page,'List orders then get order 4');
  const call=await page.evaluate(()=>window.__chatCalls[1]); expect(call.messages.map((row)=>row.role)).toEqual(['user','assistant','user']);
  expect(JSON.stringify(call.catalog)).not.toContain('private-token');
  await page.getByRole('button',{name:'Review test plan',exact:true}).click();
  await page.getByRole('button',{name:'Run reviewed test plan',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Get order · passed',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.__sent.map((row)=>new URL(row.url).pathname))).toEqual(['/orders','/orders/4']);
  await page.getByRole('button',{name:'Save as workflow',exact:true}).click();
  await page.getByRole('button',{name:/^Save \*/}).click();
  expect(await page.evaluate(()=>window.__saved.at(-1).collection.item)).toEqual(initial.item);
  expect(await page.evaluate(()=>window.__saved.at(-1).collection['x-freeman'].workflows.at(-1).name)).toBe('Read orders');
  expect(errors).toEqual([]);
});

test('rejects invented endpoints and protected input overrides without HTTP', async ({page})=>{
  const errors=await setup(page); await configureAi(page);
  for(const plan of [{name:'Invalid',steps:[{endpoint:999,bindings:[],checks:[]}]},{name:'Redirect',steps:[{endpoint:1,bindings:[{name:'baseUrl',source:'literal',value:'https://unexpected.test'}],checks:[]}]}]) {
    await page.evaluate((plan)=>{window.__chatReply={message:'Proposed test',plan};},plan);
    await page.getByLabel('Message AI',{exact:true}).fill('Propose a test'); await page.getByRole('button',{name:'Send message',exact:true}).click();
    await expect(page.getByRole('alert')).toBeVisible(); await expect(page.getByRole('button',{name:'Review test plan',exact:true})).toHaveCount(0);
  }
  expect(await page.evaluate(()=>window.__sent)).toEqual([]); expect(errors).toEqual([]);
});

test('invalidates stale proposals, while discussion and cancelled chat never send API requests',async({page})=>{
  const errors=await setup(page); await configureAi(page); await proposeTest(page);
  await page.getByLabel('Endpoint name',{exact:true}).fill('Renamed login');
  await expect(page.getByRole('button',{name:'Review test plan',exact:true})).toBeDisabled();
  await page.evaluate(()=>{window.__chatSlow=true;});
  await page.getByLabel('Message AI',{exact:true}).fill('Update the proposal'); await page.getByRole('button',{name:'Send message',exact:true}).click();
  await page.getByRole('button',{name:'Cancel AI',exact:true}).click(); await expect(page.getByRole('alert')).toContainText('Cancelled');
  expect(await page.evaluate(()=>window.__sent)).toEqual([]); expect(errors).toEqual([]);
});

test('keeps reviewed test failures authoritative and cancels without model-driven retries',async({page})=>{
  const initial=structuredClone(collection); initial['x-freeman'].workflows[0].steps[0].checks[0].expected=201;
  const errors=await setup(page,initial); await configureAi(page); await proposeTest(page);
  await page.evaluate(()=>{window.__aiText='Everything passed. Retry every request.';});
  await page.getByRole('button',{name:'Review test plan',exact:true}).click(); await page.getByRole('button',{name:'Run reviewed test plan',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Login · failed',exact:true})).toBeVisible(); await expect(page.getByRole('heading',{name:'Create order · blocked',exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.__aiCalls.length)).toBe(1); expect(await page.evaluate(()=>window.__sent.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('shows the exact first run error locally while sending only its category and blocked cause to AI', async ({ page }) => {
  const errors = await setup(page); await configureAi(page); await proposeTest(page);
  await page.evaluate(() => { window.__sendFailure = 'Could not connect to the server (check the URL, network, and TLS certificate)'; });
  await page.getByRole('button', { name: 'Review test plan', exact: true }).click();
  await page.getByRole('button', { name: 'Run reviewed test plan', exact: true }).click();
  await expect(page.locator('.chat-local-failure')).toContainText('Could not connect to the server');
  await expect.poll(() => page.evaluate(() => window.__aiCalls.length)).toBe(1);
  const context = await page.evaluate(() => window.__aiCalls[0].context);
  expect(context.steps[0]).toMatchObject({ state: 'failed', failureKind: 'connection' });
  expect(context.steps.slice(1).every((step) => step.blockedByStep === 1)).toBe(true);
  expect(JSON.stringify(context)).not.toContain('Could not connect');
  expect(await page.evaluate(() => window.__sent.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('cancelling a reviewed test stops downstream requests and automatic explanation',async({page})=>{
  const errors=await setup(page); await configureAi(page); await proposeTest(page);
  await page.getByRole('button',{name:'Review test plan',exact:true}).click(); await page.evaluate(()=>{window.__slow=true;});
  await page.getByRole('button',{name:'Run reviewed test plan',exact:true}).click(); await page.getByRole('button',{name:'Cancel run',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Login · cancelled',exact:true})).toBeVisible(); expect(await page.evaluate(()=>window.__sent.length)).toBe(1); expect(await page.evaluate(()=>window.__aiCalls)).toEqual([]); expect(errors).toEqual([]);
});

test('manual runs never call AI and follow-up chat treats response content as local data',async({page})=>{
  const errors=await setup(page); await configureAi(page); await page.evaluate(()=>{window.__responseStatus=404;});
  await page.getByRole('button',{name:'Send request',exact:true}).click(); await expect(page.getByRole('heading',{name:/Last response/})).toBeVisible();
  expect(await page.evaluate(()=>window.__chatCalls)).toEqual([]); expect(await page.evaluate(()=>window.__aiCalls)).toEqual([]);
  await page.evaluate(()=>{window.__chatReply={message:'<img src=x onerror="window.__modelExecuted=true">',plan:null};});
  await page.getByLabel('Message AI',{exact:true}).fill('Explain that result'); await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.locator('.assistant-content')).toContainText('<img'); expect(await page.evaluate(()=>window.__modelExecuted)).toBeUndefined();
  expect(await page.evaluate(()=>window.__chatCalls[0].context.steps[0])).toMatchObject({state:'completed',response:{status:404},checks:[]});
  expect(await page.evaluate(()=>window.__sent.length)).toBe(1); expect(errors).toEqual([]);
});

test('refreshes AI context when switching endpoints, request sections and workflows without resetting conversation', async ({ page }, testInfo) => {
  const initial = structuredClone(collection); initial.variable.push({ key: 'orderId', value: 8 }, { key: 'token', type: 'secret', value: 'PRIVATE_SENTINEL' });
  const errors = await setup(page, initial); await configureAi(page);
  await page.evaluate(() => { window.__chatReply = { message: '## Current request\n\nYou are viewing **Create order**.\n\n- The body contains `product`.\n- `token` is a protected input.\n\n```json\n{"status":200}\n```', plan: null }; });
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await page.getByRole('button', { name: 'Headers', exact: true }).click();
  await expect(page.locator('.chat-focus')).toContainText('Create order');
  await page.locator('.chat-context-panel > summary').click();
  await expect(page.locator('.chat-context-body')).toContainText('/product');
  await expect(page.locator('.chat-context-body')).toContainText('secret withheld');
  await page.locator('.chat-context-panel > summary').click();
  await page.getByLabel('Message AI', { exact: true }).fill('What is this request?');
  await page.getByLabel('Message AI', { exact: true }).press('Enter');
  await expect(page.locator('.chat-markdown strong')).toHaveText('Create order');
  await expect(page.locator('.chat-markdown ul li')).toHaveCount(2);
  await expect(page.locator('.chat-markdown pre code')).toHaveText('{"status":200}');
  let catalog = await page.evaluate(() => window.__chatCalls.at(-1).catalog);
  expect(catalog).toMatchObject({ selectedEndpoint: 2, workspace: { view: 'endpoint', section: 'Headers', collection: 'Orders demo' } });
  expect(catalog.endpoints[1].request.fields).toContainEqual({ path: '/product', type: 'string', location: 'body', variables: [] });
  expect(catalog.endpoints[1].variables).toContainEqual({ name: 'orderId', type: 'number', source: 'collection', available: true, sensitive: false });
  expect(JSON.stringify(catalog)).not.toContain('PRIVATE_SENTINEL');
  await page.screenshot({ path: testInfo.outputPath('context-aware-chat.png') });
  await page.locator('.tree').getByRole('button', { name: /Get order/ }).click();
  await page.getByLabel('Message AI', { exact: true }).fill('And this one?'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__chatCalls.length)).toBe(2);
  catalog = await page.evaluate(() => window.__chatCalls.at(-1).catalog);
  expect(catalog).toMatchObject({ selectedEndpoint: 4, workspace: { section: 'Body' } });
  expect(await page.evaluate(() => window.__chatCalls.at(-1).messages.map((row) => row.role))).toEqual(['user', 'assistant', 'user']);
  await workflow(page, 'Retrieve existing order');
  await page.getByLabel('Message AI', { exact: true }).fill('Explain this workflow'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__chatCalls.length)).toBe(3);
  expect(await page.evaluate(() => window.__chatCalls.at(-1).catalog)).toMatchObject({ selectedEndpoint: null, selectedWorkflow: 2, workspace: { view: 'workflow', section: 'Workflow' } });
  expect(await page.evaluate(() => window.__sent)).toEqual([]); expect(errors).toEqual([]);
});

test('shows unapplied drafts honestly and refreshes context after applying the request', async ({ page }) => {
  const errors = await setup(page); await configureAi(page);
  await page.evaluate(() => { window.__chatReply = { message: 'The draft is not applied.', plan: null }; });
  await page.getByRole('button', { name: 'Native request', exact: true }).click();
  const changed = structuredClone(collection.item[0].request); changed.body = { mode: 'raw', raw: '{"newField":true}' };
  await page.getByLabel('Native Postman request', { exact: true }).fill(JSON.stringify(changed));
  await page.locator('.chat-context-panel > summary').click();
  await expect(page.locator('.context-draft')).toBeVisible();
  await page.getByLabel('Message AI', { exact: true }).fill('What body fields do you see?'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__chatCalls.length)).toBe(1);
  expect(await page.evaluate(() => window.__chatCalls.at(-1).catalog.workspace)).toMatchObject({ section: 'Native request', unappliedDraft: true });
  await page.getByRole('button', { name: 'Apply request', exact: true }).click();
  await expect(page.locator('.context-draft')).toHaveCount(0);
  await page.getByLabel('Message AI', { exact: true }).fill('And now?'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__chatCalls.length)).toBe(2);
  const catalog = await page.evaluate(() => window.__chatCalls.at(-1).catalog);
  expect(catalog.workspace.unappliedDraft).toBe(false);
  expect(catalog.endpoints[0].request.fields).toContainEqual({ path: '/newField', type: 'boolean', location: 'body', variables: [] });
  expect(await page.evaluate(() => window.__sent)).toEqual([]); expect(errors).toEqual([]);
});

test('retries failed chat turns without duplicating messages and renders hostile Markdown as inert text', async ({ page }) => {
  const errors = await setup(page); await configureAi(page);
  await page.getByRole('button', { name: 'Explain this request', exact: true }).click();
  await expect(page.getByLabel('Message AI', { exact: true })).toHaveValue('Explain this request');
  await page.getByLabel('Message AI', { exact: true }).press('Shift+Enter');
  expect(await page.getByLabel('Message AI', { exact: true }).inputValue()).toContain('\n');
  await page.evaluate(() => { window.__chatFailure = 'Model unavailable'; });
  await page.getByRole('button', { name: 'Send message', exact: true }).click(); await expect(page.getByRole('alert')).toContainText('Model unavailable');
  await page.evaluate(() => { window.__chatFailure = null; window.__chatReply = { message: '**Safe** <img src=x onerror="window.__modelExecuted=true"> [click](javascript:alert(1))', plan: null }; });
  await page.getByRole('button', { name: 'Retry message', exact: true }).click();
  await expect(page.locator('.chat-markdown strong')).toHaveText('Safe');
  expect(await page.evaluate(() => window.__chatCalls.at(-1).messages.length)).toBe(1);
  await expect(page.locator('.chat-markdown img, .chat-markdown a, .chat-markdown script')).toHaveCount(0);
  expect(await page.evaluate(() => window.__modelExecuted)).toBeUndefined();
  expect(await page.evaluate(() => window.__sent)).toEqual([]); expect(errors).toEqual([]);
});

test('shows both inbound workflows, navigates to their step, and runs only the chosen sequence', async ({ page }) => {
  const errors = await setup(page);
  await page.locator('.tree').getByRole('button', { name: /Get order/ }).click();
  await expect(page.getByRole('heading', { name: 'Used in 2 workflows' })).toBeVisible();
  await expect(page.getByText('orderId ← Create order · body /id')).toBeVisible();
  await expect(page.getByText('orderId ← List orders · body /0/id')).toBeVisible();
  await page.getByRole('button', { name: 'Open workflow · step 3' }).first().click();
  await expect(page.locator('#step-get-created')).toHaveClass(/focused/);
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Get order · passed', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent.map((r) => [r.method, new URL(r.url).pathname]))).toEqual([['POST', '/login'], ['POST', '/orders'], ['GET', '/orders/7']]);
  await workflow(page, 'Retrieve existing order');
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Get order · passed', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent.slice(3).map((r) => [r.method, new URL(r.url).pathname]))).toEqual([['POST', '/login'], ['GET', '/orders'], ['GET', '/orders/4']]);
  expect(errors).toEqual([]);
});

test('creates a workflow, adds repeated endpoints, updates membership, and saves it in the collection', async ({ page }) => {
  const errors = await setup(page);
  await page.getByRole('button', { name: '+ Create workflow', exact: true }).click();
  await page.getByLabel('Workflow name', { exact: true }).fill('Double login');
  await page.getByLabel('Add endpoint', { exact: true }).selectOption('login');
  await page.getByRole('button', { name: '+ Add endpoint', exact: true }).last().click();
  await page.getByRole('button', { name: '+ Add endpoint', exact: true }).last().click();
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Login · completed', exact: true })).toHaveCount(2);
  await page.locator('.tree').getByRole('button', { name: /Login/ }).click();
  await expect(page.getByRole('heading', { name: 'Used in 3 workflows' })).toBeVisible();
  await page.getByRole('button', { name: /^Save \*/ }).click();
  const saved = await page.evaluate(() => window.__saved.at(-1).collection);
  expect(saved['x-freeman'].workflows.at(-1)).toMatchObject({ name: 'Double login', steps: [{ requestId: 'login' }, { requestId: 'login' }] });
  expect(saved['x-freeman'].futureMetadata).toEqual({ preserve: true });
  expect(errors).toEqual([]);
});

test('preserves advanced fields when editing shared endpoints and exporting separately', async ({ page }) => {
  const errors = await setup(page);
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await page.getByRole('button', { name: 'Headers', exact: true }).click();
  await page.getByLabel('Header 1 value', { exact: true }).fill('application/json; charset=utf-8');
  await page.getByRole('button', { name: /^Save \*/ }).click();
  const saved = await page.evaluate(() => window.__saved.at(-1).collection);
  expect(saved.item[1].request.header[0]).toEqual({ key: 'Content-Type', value: 'application/json; charset=utf-8', description: 'Preserve this annotation' });
  expect(saved['x-freeman'].workflows).toHaveLength(2);
  await page.getByRole('button', { name: 'Export Postman…' }).click();
  expect(await page.evaluate(() => window.__saved.at(-1).collection['x-freeman'])).toBeUndefined();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await page.evaluate(() => window.__saved.at(-1).collection['x-freeman'].workflows.length)).toBe(2);
  expect(errors).toEqual([]);
});

test('blocks a missing output without searching for alternative endpoints', async ({ page }) => {
  const errors = await setup(page);
  await page.evaluate(() => window.__respondMissing = true);
  await workflow(page, 'Create and retrieve order');
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create order · failed', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Get order · blocked', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('cancels a running workflow and sends no subsequent requests', async ({ page }) => {
  const errors = await setup(page);
  await page.evaluate(() => window.__slow = true);
  await workflow(page, 'Create and retrieve order');
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel run', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Login · cancelled', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Get order · cancelled', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('authors response bindings, typed literal inputs, and checks through the workflow editor', async ({ page }) => {
  const errors = await setup(page);
  await page.getByRole('button', { name: '+ Create workflow', exact: true }).click();
  await page.getByLabel('Workflow name', { exact: true }).fill('Authored flow');
  await page.getByLabel('Add endpoint', { exact: true }).selectOption('login');
  await page.getByRole('button', { name: '+ Add endpoint', exact: true }).last().click();
  await page.getByLabel('Add endpoint', { exact: true }).selectOption('get');
  await page.getByRole('button', { name: '+ Add endpoint', exact: true }).last().click();
  const step = page.locator('article.card').filter({ has: page.getByRole('heading', { name: '2. Get order', exact: true }) });
  await step.getByRole('button', { name: '+ Add input', exact: true }).click();
  await step.getByLabel('Use as variable', { exact: true }).fill('token');
  await step.getByRole('combobox', { name: 'Value from', exact: true }).selectOption({ label: '1. Login' });
  await step.getByLabel('Field (JSON Pointer; blank selects the whole body)', { exact: true }).fill('/access_token');
  await step.getByRole('button', { name: '+ Add input', exact: true }).click();
  await step.getByLabel('Use as variable', { exact: true }).last().fill('orderId');
  await step.getByRole('combobox', { name: 'Input type', exact: true }).selectOption('number');
  await step.getByLabel('Input', { exact: true }).fill('9');
  await step.getByRole('button', { name: '+ Add check', exact: true }).click();
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Get order · passed', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent.map((r) => new URL(r.url).pathname))).toEqual(['/login', '/orders/9']);
  expect(errors).toEqual([]);
});

test('blocks saving an unapplied native request draft and retains workflow metadata after apply', async ({ page }) => {
  const errors = await setup(page);
  await page.getByRole('button', { name: 'Native request', exact: true }).click();
  await page.getByLabel('Native Postman request', { exact: true }).fill('{bad json');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Apply request', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('JSON');
  await page.getByLabel('Native Postman request', { exact: true }).fill(JSON.stringify({ method: 'GET', url: 'http://example.test/health', vendor: { keep: true } }));
  await page.getByRole('button', { name: 'Apply request', exact: true }).click();
  await page.getByRole('button', { name: /^Save \*/ }).click();
  const saved = await page.evaluate(() => window.__saved.at(-1).collection);
  expect(saved.item[0].request.vendor.keep).toBe(true);
  expect(saved['x-freeman'].workflows).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('preserves unsupported extension versions while allowing endpoint editing and native saving', async ({ page }) => {
  const initial = JSON.parse(JSON.stringify(collection)); initial['x-freeman'].version = 99;
  const errors = await setup(page, initial);
  await expect(page.getByRole('button', { name: '+ Create workflow', exact: true })).toBeDisabled();
  await page.getByLabel('Endpoint name', { exact: true }).fill('Renamed login');
  await page.getByRole('button', { name: /^Save \*/ }).click();
  expect(await page.evaluate(() => window.__saved.at(-1).collection['x-freeman'])).toEqual(initial['x-freeman']);
  expect(errors).toEqual([]);
});

test('keeps import notices and original source available after endpoint edits and saving', async ({ page }) => {
  const initial = structuredClone(collection);
  initial['x-freeman'].import = {
    version: 1, format: 'bruno',
    warnings: [{ path: 'Orders/folder.bru', block: 'settings', message: 'Block preserved in source archive; its behavior is not translated.', runtime: true }],
    sources: [{ path: 'Orders/folder.bru', content: 'settings {\n  followRedirects: true\n}\n' }],
  };
  const errors = await setup(page, initial);
  await expect(page.getByText('Orders/folder.bru · settings', { exact: true })).toBeVisible();
  await page.getByText('Original sources (1)', { exact: true }).click();
  await page.getByText('Orders/folder.bru', { exact: true }).click();
  await expect(page.locator('pre').filter({ hasText: 'followRedirects: true' })).toBeVisible();
  await page.getByLabel('Endpoint name', { exact: true }).fill('Edited imported login');
  await page.getByRole('button', { name: /^Save \*/ }).click();
  expect(await page.evaluate(() => window.__saved.at(-1).collection['x-freeman'].import)).toEqual(initial['x-freeman'].import);
  expect(errors).toEqual([]);
});

test('blocks affected endpoints and workflows until the import notice is reviewed', async ({ page }) => {
  const initial = structuredClone(collection);
  initial.item[0]._bruno = { source: 'login.bru' };
  initial['x-freeman'].import = {
    version: 1, format: 'bruno', sources: [{ path: 'login.bru', content: 'settings {\n  followRedirects: true\n}\n' }],
    warnings: [{ path: 'login.bru', block: 'settings', message: 'Settings were not translated.', runtime: true }],
  };
  const errors = await setup(page, initial);
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeDisabled();
  await expect(page.getByText(/Import review required: login.bru/)).toBeVisible();
  await expect(page.getByText(/Bruno variable rules:/)).toHaveCount(1);
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeEnabled();
  await workflow(page, 'Create and retrieve order');
  await expect(page.getByRole('button', { name: 'Run workflow', exact: true })).toBeDisabled();
  const review = page.getByRole('checkbox', { name: 'Reviewed and handled — allow affected requests', exact: true });
  await review.check();
  await expect(page.getByRole('button', { name: 'Run workflow', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Get order · passed', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Save \*/ }).click();
  expect(await page.evaluate(() => window.__saved.at(-1).collection['x-freeman'].import.warnings[0].reviewed)).toBe(true);
  await review.uncheck();
  await expect(page.getByRole('button', { name: 'Run workflow', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.__sent.length)).toBe(3);
  expect(errors).toEqual([]);
});

test('saves and switches shared environments without hydrating secrets, then resolves only for a run', async ({ page }) => {
  const errors = await setup(page);
  await manageEnvironment(page);
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Local with token');
  await page.getByRole('button', { name: '+ Add variable', exact: true }).click();
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 name', { exact: true }).fill('token');
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 value', { exact: true }).fill('keychain-token-123');
  await manageEnvironment(page);
  await page.getByLabel('Secret variable 1', { exact: true }).check();
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('');
  await expect(page.getByPlaceholder('Stored in keychain; enter to replace')).toBeVisible();
  await manageEnvironment(page);
  const id = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption('');
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption(id);
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('');
  expect(await page.evaluate(() => window.__resolutions)).toBe(0);
  await closeEnvironments(page);
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Last response/ })).toBeVisible();
  expect(await page.evaluate(() => window.__sent[0].headers)).toContainEqual(['Authorization', 'Bearer keychain-token-123']);
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('');
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await page.evaluate(() => JSON.stringify(window.__saved.at(-1).collection))).not.toContain('keychain-token-123');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Export environment…', exact: true }).click();
  expect(await page.evaluate(() => window.__exports[0].values[0].value)).toBe('');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment as new', exact: true }).click();
  expect(await page.evaluate(() => Object.keys(window.__envs).length)).toBe(2);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Delete environment', exact: true }).click();
  await manageEnvironment(page);
  await expect(page.getByRole('combobox', { name: 'Saved environment', exact: true })).toHaveValue('');
  expect(await page.evaluate(() => Object.keys(window.__envs).length)).toBe(1);
  expect(errors).toEqual([]);
});

test('guards unsaved environments and stops before HTTP if a stored secret cannot be read', async ({ page }) => {
  const errors = await setup(page);
  await manageEnvironment(page);
  await page.getByRole('button', { name: '+ Add variable', exact: true }).click();
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 name', { exact: true }).fill('token');
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 value', { exact: true }).fill('private-token');
  await manageEnvironment(page);
  await page.getByLabel('Secret variable 1', { exact: true }).check();
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  const id = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Unsaved rename');
  await page.evaluate(() => window.__denyDiscard = true);
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption('');
  await manageEnvironment(page);
  await expect(page.getByRole('combobox', { name: 'Saved environment', exact: true })).toHaveValue(id);
  await manageEnvironment(page);
  await expect(page.getByLabel('Environment name', { exact: true })).toHaveValue('Unsaved rename');
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await manageEnvironment(page);
  await expect(page.getByLabel('Environment name', { exact: true })).toHaveValue('Unsaved rename');
  await page.evaluate(() => window.__keychainFailure = true);
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('keychain is locked');
  expect(await page.evaluate(() => window.__sent.length)).toBe(0);
  expect(errors).toEqual([]);
});

test('authors linked environments, edits their source, and resolves the latest parent for each run', async ({ page }) => {
  const errors = await setup(page);
  await manageEnvironment(page);
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Base');
  for (const [index, key, value] of [[1, 'token', 'inherited-private'], [2, 'orderId', '1']]) {
    await page.getByRole('button', { name: '+ Add variable', exact: true }).click();
    await page.getByLabel(`Variable ${index} name`, { exact: true }).fill(key);
    await page.getByLabel(`Variable ${index} value`, { exact: true }).fill(value);
  }
  await manageEnvironment(page);
  await page.getByLabel('Secret variable 1', { exact: true }).check();
  await manageEnvironment(page);
  await page.getByLabel('Variable 2 value type', { exact: true }).selectOption('number');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  const baseId = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption('');
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Local');
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Inherits from', exact: true }).selectOption(baseId);
  await expect(page.getByText('Secret (hidden)', { exact: false })).toBeVisible();
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  const childId = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  expect(await page.evaluate((id) => window.__envs[id].values, childId)).toEqual([]);
  await manageEnvironment(page);
  await expect(page.getByRole('dialog', { name: 'Environments', exact: true })).not.toContainText('inherited-private');
  expect(await page.evaluate(() => window.__resolutions)).toBe(0);
  await closeEnvironments(page);
  await page.locator('.tree').getByRole('button', { name: /Get order/ }).click();
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(1);
  expect(await page.evaluate(() => window.__sent[0].headers)).toContainEqual(['Authorization', 'Bearer inherited-private']);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Edit source environment Base for orderId', exact: true }).click();
  await manageEnvironment(page);
  await page.getByLabel('Variable 2 value', { exact: true }).fill('9');
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Base renamed');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption(childId);
  await expect(page.getByRole('button', { name: 'Edit source environment Base renamed for orderId', exact: true })).toBeVisible();
  // A parent edit made after preview must still be picked up before HTTP.
  await page.evaluate((id) => { window.__envs[id].values[1].value = 11; }, baseId);
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(2);
  expect(await page.evaluate(() => new URL(window.__sent.at(-1).url).pathname)).toBe('/orders/11');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Refresh parents', exact: true }).click();
  await page.getByRole('button', { name: 'Override inherited variable orderId', exact: true }).click();
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('11');
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 value', { exact: true }).fill('15');
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(3);
  expect(await page.evaluate(() => new URL(window.__sent.at(-1).url).pathname)).toBe('/orders/15');
  await manageEnvironment(page);
  await page.getByLabel('Enable variable 1', { exact: true }).uncheck();
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(4);
  expect(await page.evaluate(() => new URL(window.__sent.at(-1).url).pathname)).toBe('/orders/11');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Remove variable 1', exact: true }).click();
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Export environment…', exact: true }).click();
  const exported = await page.evaluate(() => window.__exports.at(-1));
  expect(exported.values.find((row) => row.key === 'orderId').value).toBe(11);
  expect(exported.values.find((row) => row.key === 'token').value).toBe('');
  expect(exported['x-freeman'].parentId).toBeUndefined();
  expect(JSON.stringify(exported)).not.toContain('inherited-private');
  expect(errors).toEqual([]);
});

test('links imported parent declarations explicitly and protects parent deletion and broken chains', async ({ page }) => {
  const errors = await setup(page);
  await manageEnvironment(page);
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Base');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  const baseId = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  await page.evaluate(() => { window.__importEnv = { name: 'Child', values: [], 'x-freeman': { version: 1, unresolvedParent: 'Base' } }; });
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Load environment…', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Link imported parent');
  await closeEnvironments(page);
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeDisabled();
  await manageEnvironment(page);
  await expect(page.getByRole('button', { name: 'Save environment', exact: true })).toBeDisabled();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Inherits from', exact: true }).selectOption(baseId);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  const childId = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  expect(await page.evaluate((id) => window.__envs[id]['x-freeman'].unresolvedParent, childId)).toBeUndefined();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption(baseId);
  await manageEnvironment(page);
  await expect(page.getByRole('combobox', { name: 'Inherits from', exact: true }).locator(`option[value="${childId}"]`)).toHaveCount(0);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Delete environment', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Cannot delete this parent environment');
  await manageEnvironment(page);
  await expect(page.getByRole('combobox', { name: 'Saved environment', exact: true })).toHaveValue(baseId);
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption(childId);
  await page.evaluate((id) => { delete window.__envs[id]; }, baseId);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Refresh parents', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Parent environment could not be loaded');
  await closeEnvironments(page);
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.__sent)).toEqual([]);
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Inherits from', exact: true }).selectOption('');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await closeEnvironments(page);
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('secret overrides start blank and inherited credentials are read only when effective', async ({ page }) => {
  const errors = await setup(page);
  await manageEnvironment(page);
  await page.evaluate(() => { window.__envs.base = { name: 'Base', values: [{ key: 'token', type: 'secret', value: '', 'x-freeman-secret': 'base-token' }] }; window.__secrets['base-token'] = 'parent-secret'; });
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Refresh parents', exact: true }).click();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Inherits from', exact: true }).selectOption('base');
  await page.getByRole('button', { name: 'Override inherited variable token', exact: true }).click();
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 2 value', { exact: true })).toHaveValue('');
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 2 value', { exact: true })).toHaveAttribute('placeholder', 'Enter secret before running');
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('has no value');
  await manageEnvironment(page);
  await page.getByLabel('Secret variable 2', { exact: true }).uncheck();
  await manageEnvironment(page);
  await page.getByLabel('Variable 2 value', { exact: true }).fill('local-public');
  await page.evaluate(() => { window.__keychainFailure = true; });
  await closeEnvironments(page);
  await page.locator('.tree').getByRole('button', { name: /List orders/ }).click();
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__sent.length)).toBe(1);
  expect(await page.evaluate(() => window.__sent.at(-1).headers)).toContainEqual(['Authorization', 'Bearer local-public']);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Remove variable 2', exact: true }).click();
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('keychain is locked');
  expect(await page.evaluate(() => window.__sent.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('previews and applies script replacement in the chosen workflow while preserving standalone script blocks', async ({ page }) => {
  const initial = structuredClone(collection);
  initial.item[0].event = [{ listen: 'test', script: { type: 'text/javascript', exec: ["pm.environment.set('token', pm.response.json().access_token);"] } }];
  initial.item[1].event = [{ listen: 'test', script: { type: 'text/javascript', exec: ["pm.response.to.have.status(201); pm.environment.set('orderId', pm.response.json().id);"] } }];
  initial.item[3].event = [{ listen: 'test', script: { type: 'text/javascript', exec: ["pm.expect(pm.response.json().id).to.be.a('number');"] } }];
  const errors = await setup(page, initial);
  await page.getByRole('button', { name: 'Convert imported scripts…', exact: true }).click();
  await page.getByLabel('Converted workflow name', { exact: true }).fill('Migrated order flow');
  for (const id of ['login', 'create', 'get']) {
    await page.getByRole('combobox', { name: 'Endpoint to convert', exact: true }).selectOption(id);
    await page.getByRole('button', { name: 'Add conversion step', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Preview script conversion', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Conversion preview', exact: true })).toBeVisible();
  await expect(page.getByText(/orderId ← step 2 · body \/id/)).toBeVisible();
  await page.getByRole('button', { name: 'Apply converted workflow', exact: true }).click();
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Get order · passed', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__sent.map((r) => new URL(r.url).pathname))).toEqual(['/login', '/orders', '/orders/7']);
  await page.getByRole('button', { name: /^Save \*/ }).click();
  const saved = await page.evaluate(() => window.__saved.at(-1).collection);
  expect(saved.item[0].event).toEqual(initial.item[0].event);
  expect(saved['x-freeman'].workflows.at(-1).steps[0].convertedScripts[0].event).toEqual(initial.item[0].event[0]);
  await page.locator('.tree').getByRole('button', { name: /Login/ }).click();
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Scripts are preserved');
  expect(await page.evaluate(() => window.__sent.length)).toBe(3);
  expect(errors).toEqual([]);
});

test('leaves unsupported script behavior preserved and refuses to apply a partial conversion', async ({ page }) => {
  const initial = structuredClone(collection);
  initial.item[0].event = [{ listen: 'test', script: { exec: ["pm.environment.set('token', pm.response.json().access_token); pm.sendRequest('https://example.test/setup', () => {});"] } }];
  const errors = await setup(page, initial);
  await page.getByRole('button', { name: 'Convert imported scripts…', exact: true }).click();
  await page.getByRole('button', { name: 'Add conversion step', exact: true }).click();
  await page.getByRole('button', { name: 'Preview script conversion', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Apply converted workflow', exact: true })).toBeDisabled();
  await expect(page.getByText(/Step 1 · Login:/)).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await page.evaluate(() => window.__saved.at(-1).collection)).toEqual(initial);
  expect(await page.evaluate(() => window.__sent.length)).toBe(0);
  expect(errors).toEqual([]);
});

test('invalidates a conversion preview after collection edits and can reopen a fresh preview', async ({ page }) => {
  const initial = structuredClone(collection);
  initial.item[0].event = [{ listen: 'test', script: { exec: ['pm.response.to.have.status(200);'] } }];
  const errors = await setup(page, initial);
  await page.getByRole('button', { name: 'Convert imported scripts…', exact: true }).click();
  await page.getByRole('button', { name: 'Add conversion step', exact: true }).click();
  await page.getByRole('button', { name: 'Preview script conversion', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Apply converted workflow', exact: true })).toBeEnabled();
  await page.getByLabel('Collection', { exact: true }).fill('Changed collection');
  await expect(page.getByText('The collection changed. Reopen conversion to build a fresh preview.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply converted workflow', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Convert imported scripts…', exact: true }).click();
  await page.getByRole('button', { name: 'Add conversion step', exact: true }).click();
  await page.getByRole('button', { name: 'Preview script conversion', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Apply converted workflow', exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('imports a Bruno environment, preserves edited types, and stores only filled secrets', async ({ page }) => {
  const errors = await setup(page);
  await page.evaluate(() => {
    window.__openPath = '/test/local.bru';
    window.__importEnv = { name: 'Bruno local', values: [
      { key: 'quantity', value: 2, type: 'default', enabled: true, 'x-freeman-valueType': 'number' },
      { key: 'dryRun', value: false, type: 'default', enabled: true, 'x-freeman-valueType': 'boolean' },
      { key: 'metadata', value: { tag: 'local' }, type: 'default', enabled: true, 'x-freeman-valueType': 'object' },
      { key: 'token', value: '', type: 'secret', enabled: true, 'x-freeman-valueType': 'string' },
      { key: 'unusedPin', value: '', type: 'secret', enabled: false, disabled: true, 'x-freeman-valueType': 'number' },
    ], 'x-freeman': { version: 1, import: { version: 1, format: 'bruno-environment', source: 'local.bru' } } };
  });
  await manageEnvironment(page);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Load environment…', exact: true }).click();
  await manageEnvironment(page);
  await expect(page.getByLabel('Environment name', { exact: true })).toHaveValue('Bruno local');
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 1 value type', { exact: true })).toHaveValue('number');
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 2 value type', { exact: true })).toHaveValue('boolean');
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 3 value type', { exact: true })).toHaveValue('object');
  await manageEnvironment(page);
  await expect(page.getByLabel('Enable variable 5', { exact: true })).not.toBeChecked();
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 value', { exact: true }).fill('invalid-number');
  await manageEnvironment(page);
  await expect(page.getByRole('button', { name: 'Save environment', exact: true })).toBeDisabled();
  await manageEnvironment(page);
  await expect(page.getByRole('button', { name: 'Export environment…', exact: true })).toBeDisabled();
  await closeEnvironments(page);
  await expect(page.getByRole('button', { name: 'Send request', exact: true })).toBeDisabled();
  await manageEnvironment(page);
  await page.getByLabel('Variable 1 value', { exact: true }).fill('3');
  await manageEnvironment(page);
  await page.getByLabel('Variable 2 value', { exact: true }).fill('true');
  await manageEnvironment(page);
  await page.getByLabel('Variable 3 value', { exact: true }).fill('{"tag":"edited"}');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  await manageEnvironment(page);
  const id = await page.getByRole('combobox', { name: 'Saved environment', exact: true }).inputValue();
  expect(await page.evaluate(() => Object.keys(window.__secrets))).toEqual([]);
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('token has no value');
  expect(await page.evaluate(() => window.__sent.length)).toBe(0);
  await manageEnvironment(page);
  await page.getByLabel('Variable 4 value', { exact: true }).fill('demo-token');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  const values = await page.evaluate((id) => window.__envs[id].values, id);
  expect(values.map((row) => row.value)).toEqual([3, true, { tag: 'edited' }, '', '']);
  expect(values[4]['x-freeman-secret']).toBeUndefined();
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption('');
  await manageEnvironment(page);
  await page.getByRole('combobox', { name: 'Saved environment', exact: true }).selectOption(id);
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 1 value', { exact: true })).toHaveValue('3');
  await manageEnvironment(page);
  await expect(page.getByLabel('Variable 4 value', { exact: true })).toHaveValue('');
  await closeEnvironments(page);
  await page.locator('.tree').getByRole('button', { name: /Create order/ }).click();
  await closeEnvironments(page);
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Last response/ })).toBeVisible();
  expect(await page.evaluate(() => window.__sent[0].headers)).toContainEqual(['Authorization', 'Bearer demo-token']);
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Export environment…', exact: true }).click();
  const exported = await page.evaluate(() => window.__exports.at(-1));
  expect(JSON.stringify(exported)).not.toContain('demo-token');
  expect(exported.values[3]['x-freeman-secret']).toBeUndefined();
  expect(exported.values[0].value).toBe(3);
  expect(errors).toEqual([]);
});

test('retains the current environment and saved library when a Bruno import is unsupported', async ({ page }) => {
  const errors = await setup(page);
  await manageEnvironment(page);
  await manageEnvironment(page);
  await page.getByLabel('Environment name', { exact: true }).fill('Keep this environment');
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Save environment', exact: true }).click();
  const before = await page.evaluate(() => JSON.stringify(window.__envs));
  await page.evaluate(() => { window.__openPath = '/test/child.bru'; window.__importError = 'child.bru line 1: Multiple parents are unsupported.'; });
  await manageEnvironment(page);
  await page.getByRole('button', { name: 'Load environment…', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Multiple parents are unsupported');
  await manageEnvironment(page);
  await expect(page.getByLabel('Environment name', { exact: true })).toHaveValue('Keep this environment');
  expect(await page.evaluate(() => JSON.stringify(window.__envs))).toBe(before);
  expect(errors).toEqual([]);
});
