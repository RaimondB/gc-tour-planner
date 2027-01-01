# Repository layout

```
~/repos/gc-tour-planner/
├── apps/
│   ├── api/                   # NestJS service
│   │   ├── src/
│   │   │   ├── config/        # base: settings that several modules read
│   │   │   ├── database/      # base: the Kysely connection
│   │   │   ├── queues/        # base: BullMQ queues + payload types
│   │   │   ├── <module>/      # one folder per module, listed in backend.md
│   │   │   ├── scripts/       # commands that are run by hand
│   │   │   ├── app.module.ts  # the top: registers the modules
│   │   │   └── main.ts
│   │   └── test/              # integration tests + tests of the repo's scripts
│   └── web/                   # React + Vite + MapLibre
│       ├── src/
│       │   ├── features/      # one folder per module
│       │   │   ├── account/, my-tours/, shared-tour/, landing/, privacy/   # pages
│       │   │   ├── search/, planning/, save-tour/, tours/, map/, location/   # find, plan, save, show
│       │   │   ├── caches/        # a cache's attributes, as icons and chips
│       │   │   ├── walk/, activities/, devices/   # walk it, look back, on a device
│       │   │   ├── upload/, data/ # import caches, how old the data is
│       │   │   ├── route-profiles/, settings/ # planner settings
│       │   │   ├── auth/, admin/  # sign in, operator tools
│       │   │   └── shell/     # what is around the pages: panels, offline, install
│       │   ├── lib/           # base: API client, storage in the browser, helpers
│       │   ├── App.tsx, router.tsx, AppRouter.tsx   # the top: the map page, the routes
│       │   └── main.tsx
│       └── e2e/               # Playwright specs
├── packages/
│   ├── shared/                # zod schemas, types, GPX parser, geo utils, TSP
│   ├── db/                    # Kysely schema types + migrations
│   └── config/                # eslint, prettier, tsconfig presets; the module check
├── infra/
│   ├── docker-compose.yml     # postgres, valkey, osrm, api, web, jobs
│   ├── docker-compose.dev.yml # hot-reload overrides
│   ├── osrm/                  # OSM extract download + osrm-extract/contract scripts
│   └── Dockerfile.*           # api, web, jobs
├── docs/                      # requirements/, architecture/, design/, sdlc/, adr/, LICENSING.md
├── .claude/agents/            # subagent definitions for Claude Code
├── .claude/skills/            # task guides for Claude Code (feature flow, test levels, PWA)
├── .github/workflows/         # ci.yml (lint+test+build), images.yml
├── CLAUDE.md                  # agent instructions for this repo
├── turbo.json
├── pnpm-workspace.yaml
└── README.md
```

The monorepo is structured so:

- **`apps/`** = deployables.
- **`packages/`** = code shared between deployables. Anything you'd want to reuse from both `api` and `web` (zod schemas, GPX parser, geometry helpers, TSP solver) belongs in `packages/shared`.
- **`infra/`** = container orchestration + bootstrap scripts. The host-level dev experience is `docker compose up` from this folder.
- **No source code outside those three trees.** Don't drop helpers at the repo root.
- **Modules never import each other in a circle,** and the base never imports a feature ([ADR-0060](../adr/0060-modules-without-circles.md)). `pnpm modules <folder>` prints which modules a change there can reach.
