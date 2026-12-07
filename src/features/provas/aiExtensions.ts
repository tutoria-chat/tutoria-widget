/**
 * Known AI browser extension check — a TypeScript port of the probe in
 * quizaccess_integridade (js/aiext.js + classes/local/aiext.php).
 *
 * Probes ONLY the extensions on this signature list (a file the extension
 * exposes to every website, an element it adds to the page, or a global it
 * defines) and returns the NAMES found — never the student's list of
 * extensions. It sees that an extension is installed, not that it was used.
 * Resource probes work in Chromium browsers only (Firefox/Safari give
 * extensions per-install addresses).
 *
 * The list mirrors the plugin's DEFAULT_SIGNATURES (Claude in Chrome 1.0.109).
 * Extension updates can change the file names — keep it in sync with the plugin.
 */

type Signature =
  | { name: string; type: 'resource'; id: string; paths: string[] }
  | { name: string; type: 'dom'; selector: string }
  | { name: string; type: 'global'; path: string };

export const AI_EXTENSION_SIGNATURES: Signature[] = [
  {
    name: 'Claude in Chrome',
    type: 'resource',
    id: 'fcoeoabgfenejglbffodgkkbkcdhcgfn',
    paths: [
      'assets/agent-visual-indicator.js-DW-p-5ZZ.js',
      'assets/accessibility-tree.js-DnUqc18a.js',
      'assets/cursor-motion.js-uBhCC_Vx.js',
    ],
  },
];

const PROBE_TIMEOUT_MS = 3000;

function withTimeout(promise: Promise<boolean>): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      done = true;
      resolve(false);
    }, PROBE_TIMEOUT_MS);
    promise.then(
      (v) => {
        if (!done) {
          clearTimeout(timer);
          resolve(!!v);
        }
      },
      () => {
        if (!done) {
          clearTimeout(timer);
          resolve(false);
        }
      },
    );
  });
}

async function probeResource(id: string, paths: string[]): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  const results = await Promise.all(
    paths.map((path) =>
      withTimeout(
        fetch(`chrome-extension://${id}/${path}`, { method: 'GET', cache: 'no-store' }).then((r) => r.ok),
      ),
    ),
  );
  return results.includes(true);
}

function probeDom(selector: string): boolean {
  try {
    return !!document.querySelector(selector);
  } catch {
    return false;
  }
}

function probeGlobal(path: string): boolean {
  try {
    let obj: any = window;
    for (const part of path.split('.')) {
      if (obj === null || obj === undefined || !(part in Object(obj))) return false;
      obj = obj[part];
    }
    return obj !== undefined;
  } catch {
    return false;
  }
}

/** Names of the listed AI extensions detected in this browser (deduplicated). */
export async function detectAiExtensions(): Promise<string[]> {
  if (typeof window === 'undefined') return [];
  const hits = await Promise.all(
    AI_EXTENSION_SIGNATURES.map(async (sig) => {
      let hit = false;
      if (sig.type === 'resource') hit = await probeResource(sig.id, sig.paths);
      else if (sig.type === 'dom') hit = probeDom(sig.selector);
      else if (sig.type === 'global') hit = probeGlobal(sig.path);
      return hit ? sig.name : null;
    }),
  );
  return hits.filter((n, i): n is string => !!n && hits.indexOf(n) === i);
}
