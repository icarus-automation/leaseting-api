# Agent Rules

## Prisma schema

Prisma models live in prisma/schema/<domain>.prisma, matching the Nest module that owns them. schema.prisma holds only the generator and datasource. A new domain gets its own file. Never add models to schema.prisma.
