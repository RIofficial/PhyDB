# Development and verification

Use Node.js 22.13 or newer with npm. From the repository root, run `npm ci`, `npm run build`, `npm test` and `npm run test:workspace`. The workspace test requires a graphical session and launches Electron with an isolated profile. A preinstalled Electron executable can be selected through STUDIO_EXE.

Run `node tests/upgrade.cjs` to check two launches against a synthetic legacy workspace. Set STUDIO_PACKAGED=1 and STUDIO_EXE for a packaged application. Use STUDIO_CHECK_BUNDLED_TOOLS=1 only for deployments that include Backup-Tools.

## Integration tests

Use a disposable PhyDB 1.15 database. The tests create and modify schemas, publish evidence, cancel queries and exercise recovery. The archive suite creates temporary databases. Never target the user's working database. Set STUDIO_DB_HOST, STUDIO_DB_PORT, STUDIO_DB_USER, STUDIO_DB_NAME and STUDIO_DB_CREDENTIAL. The credential variable holds the path to a private temporary password file. Set STUDIO_PG_TOOLS to the directory containing the backup tools and STUDIO_PLAIN_DB to a separate extension-free test database.

Run `node tests/postgres.cjs`, `node tests/tables.cjs`, `node tests/archives.cjs` and `npm run test:desktop`. To test a packaged application, set STUDIO_PACKAGED=1 and STUDIO_EXE to the installed binary.

## Changes

Keep renderer actions in src, privileged operations in desktop and the IPC allowlist in desktop/preload.cjs. Include English, Chinese and Japanese labels. Test keyboard navigation and the black theme. Do not commit user profiles, password files, database backups, test sessions or generated packages. Record unsupported platforms and failing checks explicitly. Versioned releases require a maintainer-approved license, distribution metadata and a signing decision.

## PhyDB 1.0 family builds

The repository contains Studio, the Community service controls, provisioning SQL and distribution scripts. Engine sources and binaries are external inputs. Use a clean installation of the frozen server on Ubuntu 22.04 x86-64. Do not select a database data directory. Run `bash distribution/build-runtime.sh PREFIX LICENSE_FILE STAGE` with the server installation prefix and its original COPYRIGHT file. Copy server.sh, initialize.sql and PhyDB Server.cmd from distribution to STAGE. Keep server.sh in LF format. Do not package a WSL account selection, database directory or password file.

After building the frontend, use the normal desktop target for Studio. On Windows run electron-builder with `--win dir --x64 --publish never "--config.productName=PhyDB Community" --config.appId=org.phydb.community` in a separate output directory for Community. Add STAGE as resources/Server only for Community. ZIP builds also include the local backup utilities and accompanying third-party notices in resources/Backup-Tools. Stage the three clean directories as Community, Studio and Server, each with README.md. Use `python distribution/package-archives.py ROOT` to write verified ZIPs. On Linux use `bash distribution/community-linux.sh LINUX_UNPACKED STAGE OUTPUT`. Render the brand with `python scripts/render-icon.py` using Pillow and PyMuPDF.

Test the unpacked Community executable with STUDIO_EXE and `node tests/community.cjs`. This uses a random isolated test instance on 55483, which must be free. On Windows it uses the default WSL distribution unless STUDIO_WSL_DISTRO and STUDIO_WSL_USER are specified for the test. It stops the test service and leaves the isolated data available for inspection.
