## NumberFlow

The account dialog imports `number-flow.0.6.2.js` from the same origin on demand.
The bundle includes the MIT notices for [NumberFlow](https://github.com/barvian/number-flow) and esm-env.
Pages copies the finished file without installing npm dependencies.

To rebuild from the repo root in an isolated temporary directory, run

```sh
dest="$PWD/vendor/number-flow.0.6.2.js"
build_dir="$(mktemp -d)"
(
  cd "$build_dir" || exit 1
  npm install --no-audit --no-fund --no-save number-flow@0.6.2 esm-env@1.2.2 esbuild@0.28.2
  node - "$dest" <<'JS'
const fs = require('node:fs');
const licenses = ['number-flow/LICENSE.md', 'esm-env/LICENSE']
  .map(path => fs.readFileSync('node_modules/' + path, 'utf8')).join('\n');
const notice = '/* NumberFlow 0.6.2 • https://github.com/barvian/number-flow\n' +
  'Browser ESM, built with esbuild from import "number-flow" and no external runtime.\n' +
  licenses + '\n*/';
require('esbuild').buildSync({
  stdin: {contents:'import "number-flow"', resolveDir:process.cwd()},
  bundle:true, platform:'browser', format:'esm', minify:true, target:'es2020',
  banner:{js:notice}, outfile:process.argv[2]
});
JS
)
```

For the two CSS easing curves in `weekly-quota.css`, Motion 15.1.0 generated the
`linear()` values with `spring({keyframes:[0,1], stiffness, damping, mass}).toString()`.
The parameters are alongside each curve. Only the sampled values ship to visitors.
