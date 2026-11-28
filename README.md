# Mokei

A beginner-friendly 3D modeling app for Windows, Mac and Linux.

Mokei is built around one idea: the fastest path to a first success. Place a shape, move it, change it — then take your work anywhere with standard formats (GLB / OBJ / STL). No account, no cloud, fully offline.

Status: MVP under development. The product specification lives in [docs/SPEC.md](docs/SPEC.md) (Japanese).

## Development

```sh
npm ci
npm test
npm run build
node scripts/verify-electron.mjs  # Linux headless verification; requires xvfb-run
npm start                         # build and launch locally
```

License: MIT.
