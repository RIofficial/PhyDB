"""Archive clean application trees. Never include a machine-local WSL account or test data."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(sys.argv[1]).resolve()
out = root / "Downloads"
out.mkdir(exist_ok=True)
for name, platform in [('Server','windows-linux-x64'), ('Community','windows-x64'), ('Studio','windows-x64')]:
    src = root / name
    assert (src / 'README.md').exists()
    prefix = f'PhyDB-{name}-1.0.0'
    target = out / f'{prefix}-{platform}.zip'
    with ZipFile(target,'w',ZIP_DEFLATED,compresslevel=2) as archive:
        for path in sorted(src.rglob('*')):
            if not path.is_file() or path.name=='wsl-user':
                continue
            rel=path.relative_to(src)
            if path.is_symlink() or path.suffix in {'.sqlite','.log','.dump','.key'} or set(rel.parts)&{'data','credential','test-output','PG_VERSION','pg_wal'}:
                raise ValueError(rel)
            archive.write(path, prefix + '/' + rel.as_posix())
    with ZipFile(target) as archive:
        assert archive.testzip() is None
        assert not any(k.endswith('wsl-user') for k in archive.namelist())
        assert any(k.endswith('/engine.tgz') for k in archive.namelist()) == (name!='Studio')
        assert any(k.endswith('/app.asar') for k in archive.namelist()) == (name!='Server')
    print(target.name, target.stat().st_size, flush=True)
