import {
  assert,
  fs,
  os,
  path,
  test,
  appRoot,
  runNode,
  writeExecutable,
  writeFile,
} from "../helpers.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { syncAppProductProfileToShell } from "../../../../scripts/app-product-profile.ts";

const readJson = (relativePath: string) =>
  JSON.parse(fs.readFileSync(path.join(appRoot, relativePath), "utf8"));

export {
  assert,
  fs,
  os,
  path,
  test,
  appRoot,
  runNode,
  writeExecutable,
  writeFile,
  spawnSync,
  createHash,
  syncAppProductProfileToShell,
  readJson,
};
