import { constants } from "node:fs";
import { access, chmod, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const SEGMENT = /^[\p{L}\p{N}\p{M}_-]+(?:\.[\p{L}\p{N}\p{M}_-]+)*$/u;
const RESERVED = /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/iu;

export function publicationPathKey(path) {
  if (typeof path !== "string" || path.normalize("NFC") !== path ||
      path.split("/").some((segment) => !SEGMENT.test(segment) || RESERVED.test(segment))) {
    throw new Error("PUBLICATION_PROTECTION_INVALID_PATH");
  }
  return path.toUpperCase();
}

// Resolve each expected component by its spelling. lstat on the leaf alone
// would still follow a symlink or junction in one of its ancestors.
export async function preflightPublicationPaths(root, paths, writable = []) {
  const checkout = resolve(root);
  const rootStat = await lstat(checkout, { bigint: true });
  if (!rootStat.isDirectory()) throw new Error("PUBLICATION_PROTECTION_ROOT_TYPE");
  const physicalRoot = await realpath(checkout);
  const rootEntry = { path: physicalRoot, stat: rootStat };
  const cache = new Map();
  const directories = new Map();

  async function entries(dir) {
    if (!directories.has(dir)) {
      const names = new Map();
      for (const name of await readdir(dir)) {
        const key = name.normalize("NFC").toUpperCase();
        names.set(key, [...(names.get(key) ?? []), name]);
      }
      directories.set(dir, names);
    }
    return directories.get(dir);
  }

  async function inspect(relative, directory = false) {
    const key = publicationPathKey(relative);
    const previous = cache.get(key);
    if (previous) {
      if (previous.relative !== relative || previous.directory !== directory) {
        throw new Error(`PUBLICATION_PROTECTION_PATH_ALIAS: ${relative}`);
      }
      return previous;
    }
    const slash = relative.lastIndexOf("/");
    const parent = slash < 0 ? rootEntry : await inspect(relative.slice(0, slash), true);
    const name = relative.slice(slash + 1);
    const path = join(parent.path, name);
    let stat;
    if (parent.stat) {
      const names = (await entries(parent.path)).get(name.toUpperCase()) ?? [];
      if (names.length && (names.length !== 1 || names[0] !== name)) {
        throw new Error(`PUBLICATION_PROTECTION_PATH_ALIAS: ${relative}`);
      }
      // Check even if readdir finds no match: the filesystem might resolve an
      // alternate name that its directory listing does not expose.
      stat = await lstat(path, { bigint: true }).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (stat && (!names.length || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) ||
          stat.dev !== rootStat.dev || await realpath(path) !== path)) {
        throw new Error(`PUBLICATION_PROTECTION_UNSAFE_PATH: ${relative}`);
      }
    }
    const result = { relative, directory, path, parent, stat };
    cache.set(key, result);
    return result;
  }

  for (const path of paths) await inspect(path);
  const files = new Map();
  const checkedParents = new Set();
  for (const path of writable) {
    const entry = await inspect(path);
    if (entry.stat) await access(entry.path, constants.W_OK);
    let parent = entry.parent;
    while (!parent.stat) parent = parent.parent;
    if (!checkedParents.has(parent.path)) {
      await access(parent.path, constants.W_OK);
      checkedParents.add(parent.path);
    }
    files.set(path, entry.stat ? Number(entry.stat.mode & 0o777n) : undefined);
  }
  return { root: physicalRoot, files };
}

export async function writePublicationPlan(root, entries, observedPaths) {
  const paths = new Set([...observedPaths, ...entries.keys()]);
  const verified = await preflightPublicationPaths(root, paths, entries.keys());
  const staging = await mkdtemp(join(verified.root, ".publication-generation-"));
  const staged = new Map();
  try {
    for (const [path, bytes] of entries) {
      const file = join(staging, String(staged.size));
      await writeFile(file, bytes, { flag: "wx" });
      const mode = verified.files.get(path);
      if (mode !== undefined) await chmod(file, mode);
      staged.set(path, file);
    }
    await preflightPublicationPaths(root, paths, entries.keys());
    const parents = new Set([...entries.keys()].map((path) => dirname(join(verified.root, path))));
    for (const parent of parents) await mkdir(parent, { recursive: true });
    await preflightPublicationPaths(root, paths, entries.keys());
    for (const [path, file] of staged) await rename(file, resolve(verified.root, path));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
