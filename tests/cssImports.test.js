const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { before, after, beforeEach, test } = require('node:test');

let root;
let messages = [];
let errors = [];
const folder = {
  uri: {
    get fsPath() {
      return root;
    },
  },
};
const panel = {
  onDidDispose() {},
  dispose() {},
  webview: {
    onDidReceiveMessage() {},
    postMessage(message) {
      messages.push(message);
    },
  },
};
const vscode = {
  workspace: {
    workspaceFolders: [folder],
    getWorkspaceFolder() {
      return folder;
    },
    getConfiguration() {
      return { get: () => 'project/src/globals.css' };
    },
  },
  window: {
    showErrorMessage(message) {
      errors.push(message);
    },
    setStatusBarMessage() {},
    createWebviewPanel() {
      return panel;
    },
  },
  ViewColumn: { One: 1 },
  CompletionItemKind: { Variable: 1 },
  CompletionItem: class {
    constructor(label) {
      this.label = label;
    }
  },
  MarkdownString: class {
    constructor(value) {
      this.value = value;
    }
  },
  Hover: class {
    constructor(contents) {
      this.contents = contents;
    }
  },
};

// The editor APIs are mocked; the files, PostCSS and its import resolver are real.
const originalLoad = Module._load;
let CustomCssCompletionProvider, CustomCssHoverProvider, CssClassesPanel;
try {
  Module._load = function (request, ...args) {
    return request === 'vscode'
      ? vscode
      : originalLoad.call(this, request, ...args);
  };
  ({
    CustomCssCompletionProvider,
  } = require('../dist/customCssCompletionProvider'));
  ({ CustomCssHoverProvider } = require('../dist/customCssHoverProvider'));
  ({ CssClassesPanel } = require('../dist/cssClassesPanel'));
} finally {
  Module._load = originalLoad;
}

async function write(relativePath, content) {
  const filename = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, content);
}

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'postcssense-imports-'));
  await write(
    'project/src/globals.css',
    [
      '@import "nested-package";',
      '@import "root-package/root.css";',
      '@import "./relative.css";',
      '.local-class { color: black; }',
    ].join('\n'),
  );
  await write(
    'project/node_modules/nested-package/package.json',
    JSON.stringify({ name: 'nested-package', style: 'styles/main.css' }),
  );
  await write(
    'project/node_modules/nested-package/styles/main.css',
    '@import "./more.css";\n.nested-class { color: red; }',
  );
  await write(
    'project/node_modules/nested-package/styles/more.css',
    '.transitive-class { color: orange; }',
  );
  // Existing workspace-root node_modules imports must still resolve.
  await write(
    'node_modules/root-package/root.css',
    '.root-class { color: green; }',
  );
  await write('project/src/relative.css', '.relative-class { color: blue; }');
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  messages = [];
  errors = [];
});
const expected = [
  'local-class',
  'nested-class',
  'relative-class',
  'root-class',
  'transitive-class',
];

test('completion reads nested package, transitive, root, relative and local classes', async () => {
  const line = 'composes:  from global;';
  const document = {
    uri: {},
    languageId: 'css',
    lineAt: () => ({ text: line }),
  };
  const result = await new CustomCssCompletionProvider().provideCompletionItems(
    document,
    { line: 0, character: 10 },
    {},
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(result.map((item) => item.label).sort(), expected);
});

test('hover reads classes from a package installed below the workspace root', async () => {
  const provider = new CustomCssHoverProvider();
  await provider.updateClassDefinitions();
  const document = {
    languageId: 'css',
    lineAt: () => ({ text: 'composes: nested-class from global;' }),
    getWordRangeAtPosition: () => ({}),
    getText: () => 'nested-class',
  };
  const result = await provider.provideHover(
    document,
    { line: 0, character: 11 },
    {},
  );
  assert.deepEqual(errors, []);
  assert.match(result.contents.value, /color: red;?/);
});

test('class explorer reads all imports in the same nested project', async () => {
  await CssClassesPanel.createOrShow({});
  assert.deepEqual(errors, []);
  const update = messages.find(
    (message) => message.command === 'updateClasses',
  );
  assert.deepEqual(
    update.classes.map((item) => item.className).sort(),
    expected,
  );
});
