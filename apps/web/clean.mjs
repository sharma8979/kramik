// OneDrive marks synced folders in a way Next's own clean-up mistakes for links, and the build then
// fails with EPERM. Clear the previous output first; the caches stay.
import { existsSync, readdirSync, rmSync } from 'node:fs';
if (existsSync('.next'))
  for (const name of readdirSync('.next'))
    if (name !== 'cache' && name !== 'dev')
      rmSync(`.next/${name}`, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
