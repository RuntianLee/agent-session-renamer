#!/usr/bin/env node

import { parseArgs } from "node:util";
import { renameAntigravitySession } from "./lib/antigravity-source.mjs";

// Retitles a local root Antigravity conversation through the running
// Antigravity language server's official ConversationService endpoint.
async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      strict: true,
      allowPositionals: false,
      options: {
        id: { type: "string" },
        title: { type: "string" },
        archived: { type: "string" },
      },
    }));
  } catch (error) {
    throw new Error(`arguments failed (${error.code || "parse error"})`);
  }

  const { id, title, archived: archivedRaw } = values;
  if (typeof id !== "string" || typeof title !== "string") {
    throw new Error("arguments failed: --id and --title are required");
  }
  if (!title.trim() || /[\u0000-\u001f\u007f]/.test(title) || Array.from(title).length > 200) {
    throw new Error("arguments failed: --title must be 1-200 characters without control characters");
  }

  let archived;
  if (archivedRaw !== undefined) {
    if (archivedRaw !== "true" && archivedRaw !== "false") {
      throw new Error("arguments failed: --archived must be true or false");
    }
    archived = archivedRaw === "true";
  }

  const result = await renameAntigravitySession({ id, title, archived });
  process.stdout.write(JSON.stringify(result));
}

main().catch(error => {
  process.stderr.write(`antigravity-rename failed: ${error.message}\n`);
  process.exitCode = 1;
});
