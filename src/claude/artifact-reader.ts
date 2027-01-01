import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { injectable } from 'inversify';

@injectable()
export class ArtifactReader {
  /** Nothing is extracted to disk, so the names inside the archive don't matter. */
  read(zip: Uint8Array, entry: string): Uint8Array {
    const dir = mkdtempSync(join(tmpdir(), 'worker-artifact-'));
    try {
      const file = join(dir, 'artifact.zip');
      writeFileSync(file, zip);
      return execFileSync('unzip', ['-p', file, entry], { maxBuffer: 20 * 1024 * 1024 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
