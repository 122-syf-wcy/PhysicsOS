#!/usr/bin/env python3
"""Create a bounded, metadata-free source archive for the product Docker builder."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile

SKIP_DIRS = {
    'node_modules', '.git', 'dist', 'build', 'coverage', 'target', '__pycache__',
    '.cache', '.turbo', '.gradle', 'test-results', 'playwright-report',
}
SECRET_SUFFIXES = ('.key', '.pem', '.p12', '.pfx', '.keystore', '.jks')
ROOT_INPUTS = ('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', 'eslint.config.js',
               'scripts/docker-entrypoint.mjs', 'scripts/healthcheck.mjs')


def admitted(name: str) -> bool:
    return not name.startswith(('.env', '._')) and name != '.DS_Store' and not name.endswith(
        SECRET_SUFFIXES + ('.tsbuildinfo', '.log', '.sqlite', '.sqlite-wal', '.sqlite-shm'))


def files_under(root: Path, relative: str):
    base = root / relative
    if not base.is_dir():
        return
    for directory, dirs, names in os.walk(base, followlinks=False):
        current = Path(directory)
        parts = current.relative_to(root).parts
        dirs[:] = sorted(name for name in dirs if name not in SKIP_DIRS
                         and not name.startswith('.') and not (name == 'lib' and 'src' not in parts))
        for name in sorted(names):
            source = current / name
            if admitted(name) and source.is_file() and not source.is_symlink():
                yield source


def write_snapshot(root: Path, output: Path, scope: str) -> dict:
    selected = set()
    for base in ('packages', 'tools/validation-worker'):
        selected.update(files_under(root, base))
    if scope == 'product':
        for base in ('apps/api', 'apps/web', 'apps/mobile-lab', 'overlays/harness/files/packages',
                     'overlays/harness/files/apps/web/public', 'vendor/deepseek-harness/packages',
                     'vendor/deepseek-harness/vendor', 'scripts/dev', 'scripts/deploy'):
            selected.update(files_under(root, base))
        # Retain compiler configuration transitively extended by migrated Harness UI sources.
        for name in ('tsconfig.base.client.json', 'tsconfig.base.json',
                     'scripts/types/client-build-environment/index.d.ts'):
            source = root / 'vendor/deepseek-harness' / name
            if source.is_file():
                selected.add(source)
        # Preserve every workspace importer while excluding platform-specific source trees.
        selected.update(root.glob('apps/*/package.json'))
        selected.update(root.glob('tests/*/package.json'))
    manifest = {}
    total = 0
    output.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(output, 'w') as archive:
        def add(name: str, data: bytes, mode: int = 0o644):
            nonlocal total
            info = tarfile.TarInfo(name)
            info.size, info.mode, info.mtime = len(data), mode, 0
            archive.addfile(info, io.BytesIO(data))
            manifest[name] = hashlib.sha256(data).hexdigest()
            total += len(data)
        for source in sorted(selected):
            data = source.read_bytes()
            add(source.relative_to(root).as_posix(), data, 0o755 if source.stat().st_mode & 0o111 else 0o644)
        if scope == 'core':
            package = {
                'name': 'physicsos-product-validation', 'private': True, 'type': 'module',
                'packageManager': 'pnpm@11.9.0', 'devDependencies': {
                    'typescript': '6.0.3', 'vitest': '4.1.11', 'vite': '6.4.3',
                    '@types/node': '24.10.0', '@types/react': '18.3.31',
                    '@types/react-dom': '18.3.7', 'tsx': '4.22.4', 'zod': '4.6.7',
                },
            }
            add('package.json', (json.dumps(package, indent=2) + '\n').encode())
            add('pnpm-workspace.yaml', b'packages:\n  - packages/*\n  - tools/validation-worker\n')
            add('tsconfig.base.json', (root / 'tsconfig.base.json').read_bytes())
        else:
            for name in ROOT_INPUTS:
                source = root / name
                if source.is_file():
                    add(name, source.read_bytes())
        add('vitest.product.config.ts', b"import { defineConfig } from 'vitest/config'\nexport default defineConfig({test:{globals:true,testTimeout:30000,include:['packages/**/tests/**/*.{test,spec}.ts','tools/validation-worker/tests/**/*.{test,spec}.ts'],exclude:['**/node_modules/**','**/._*']}})\n")
        digest = hashlib.sha256(json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        receipt = {'schemaVersion': 1, 'scope': scope, 'sourceDigest': digest, 'files': manifest}
        info = tarfile.TarInfo('product-source-manifest.json')
        data = (json.dumps(receipt, sort_keys=True, indent=2) + '\n').encode()
        info.size, info.mode, info.mtime = len(data), 0o644, 0
        archive.addfile(info, io.BytesIO(data))
    return {'scope': scope, 'files': len(manifest), 'sourceBytes': total,
            'archiveBytes': output.stat().st_size, 'sourceDigest': digest}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--scope', choices=('core', 'product'), default='product')
    args = parser.parse_args()
    print(json.dumps(write_snapshot(args.root.resolve(), args.output.resolve(), args.scope), ensure_ascii=False))
