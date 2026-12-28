# harness-bridge

Convierte los artefactos de personalización de un harness de programación con
IA — instrucciones, reglas, skills, comandos, agentes, servidores MCP, hooks y
permisos — al formato nativo en disco de otro harness, con un informe explícito
de todo lo que se ha descartado, aproximado o cambiado.

[![CI](https://github.com/Rubenlagolopez/harness-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Rubenlagolopez/harness-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Rubenlagolopez/harness-bridge)](https://github.com/Rubenlagolopez/harness-bridge/releases)

[English](README.md) | Español

## Por qué

Cada harness de programación con IA tiene su propia idea de dónde vive la
configuración de tu proyecto y cómo se escribe. Claude Code usa `CLAUDE.md`,
`.claude/rules/` y `.claude/commands/`; Cursor usa `AGENTS.md` y
`.cursor/rules/*.mdc`; GitHub Copilot usa `.github/copilot-instructions.md`,
`.github/instructions/` y `.github/agents/`; OpenCode, Codex, Gemini CLI,
Windsurf/Devin, Cline, Kiro, Zed, Aider, Grok y otros tienen sus propios
archivos y su propia sintaxis para instrucciones, reglas, skills, comandos,
agentes, servidores MCP, hooks y permisos. Cambiar de herramienta supone
reescribir todo eso a mano, o directamente dejar atrás tu configuración.

`harness-bridge` lee la disposición nativa de un harness en una representación
intermedia canónica (IR) y la escribe en el formato del harness de destino:

- **14 adaptadores de harness** (12 adaptadores activos específicos de harness,
  el adaptador genérico AGENTS.md + Agent Skills y el adaptador archivado de
  Roo Code), **8 tipos de artefacto**.
- **No se pierde nada en silencio.** Cada elemento o campo que el destino no
  puede expresar genera un diagnóstico en un informe de pérdidas agrupado por
  tipo de artefacto. Ves exactamente qué se descartó, se aproximó o se conservó
  con semántica con pérdida antes y después de escribir.
- **Determinista y sin conexión.** Es un convertidor de sintaxis y formato, no
  un reescritor con LLM: no hace llamadas de red, no tiene telemetría ni
  reescribe prompts.
- **Seguro por defecto.** Las escrituras se limitan a `--out`; los archivos
  existentes nunca se sobrescriben sin `--force`; los archivos de configuración
  compartidos se fusionan en profundidad; los secretos en `env`/`headers` de
  MCP se enmascaran en previsualizaciones, JSON e informes. Los archivos de
  destino los reciben tal cual o, con [`--secrets env`](#secretos), como
  referencias a variables de entorno.
- **Un único binario autocontenido.** No necesita Node.js, npm ni Bun para
  ejecutarse.

## Inicio rápido (60 segundos)

Instalación en Linux o macOS (consulta [Instalación](#instalación) para
Windows, archivos comprimidos y compilación desde el código fuente):

```sh
curl -fsSL https://raw.githubusercontent.com/Rubenlagolopez/harness-bridge/main/scripts/install.sh | sh
```

Dentro de un proyecto que ya usa Claude Code (cualquier proyecto con
`CLAUDE.md` y/o `.claude/`), previsualiza y ejecuta una conversión a Cursor:

```sh
# 1. See which harness configuration is detected in the current directory.
harness-bridge detect .

# 2. Preview the conversion: prints the file plan and loss report, writes nothing.
harness-bridge convert --from claude-code --to cursor --dry-run

# 3. Convert for real into ./converted and save a Markdown loss report.
harness-bridge convert --from claude-code --to cursor --out ./converted --report /tmp/hb-report.md

# 4. Read the loss report (also printed in the terminal; no secret values).
cat /tmp/hb-report.md
```

La salida del paso 2 tiene este aspecto (recortada; ejecutada con el fixture
incluido de Claude Code, así que tus nombres de archivo y recuentos variarán):

```text
$ harness-bridge convert --from claude-code --to cursor --dry-run
Converting claude-code -> cursor (src: ., out: ., scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions, dry-run)

Target cursor:
  plan AGENTS.md (365 bytes)
--- AGENTS.md ---
@AGENTS.md

## Claude Code

- Use 2-space indentation.
...
--- end AGENTS.md ---
  plan packages/api/AGENTS.md (115 bytes)
  plan .cursor/rules/api.mdc (225 bytes)
  ...
  plan .cursor/mcp.json [merge json] (696 bytes)
  ...
Loss report (cursor):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 54, info: 1
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (claude-md, claude-local-md, claude-claude-md) merged into AGENTS.md; Cursor has one AGENTS.md per directory
  rules: 1
    - warn/lossy [nested-security · frontmatter.description]: Field 'frontmatter.description' from claude-code is not representable in cursor; not carried over
  skills: 12
    - warn/lossy [changelog · body]: Cursor has no documented placeholder substitution syntax; {{SHELL:git diff HEAD}} replaced with readable text
    - warn/lossy [deploy · allowedTools]: Skill allowedTools (bash(git status), bash(npm run build), read) are not supported in Cursor Agents Window skills; not carried over
  ...
```

El paso 3 escribe los archivos e informa de lo que ha cambiado:

```text
$ harness-bridge convert --from claude-code --to cursor --out ./converted --report /tmp/hb-report.md
Report written to /tmp/hb-report.md
Converting claude-code -> cursor (src: ., out: ./converted, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target cursor:
  write AGENTS.md (365 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write .cursor/rules/api.mdc (225 bytes)
  ...
  wrote AGENTS.md (created)
  wrote packages/api/AGENTS.md (created)
  wrote .cursor/rules/api.mdc (created)
  ...
Loss report (cursor):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 54, info: 1
  ...
```

Cómo leer el informe de pérdidas:

- La cabecera cuenta los diagnósticos por nivel: `errors`, `warnings`, `info`.
  Los avisos **no** hacen fallar la conversión (código de salida `0`); los
  diagnósticos de nivel error o los conflictos de escritura salen con `1`.
- Cada línea es `level/code [item]: message`, o
  `level/code [item · field]: message` cuando se informa de una pérdida a
  nivel de campo en un elemento que sí se escribió. Por ejemplo,
  `warn/lossy [deploy · allowedTools]: Skill allowedTools (...) are not
  supported in Cursor ...; not carried over` indica que la skill `deploy` sí
  se escribe, pero su campo `allowedTools` no se ha conservado y por qué.
- Los diagnósticos se agrupan por tipo de artefacto (`instructions`, `rules`,
  `skills`, `commands`, `agents`, `mcp`, `hooks`, `permissions`). Los tipos
  vacíos también aparecen con `0`.
- `dropped` siempre describe un elemento completo que no se escribió y nunca
  lleva `field`; las pérdidas a nivel de campo en elementos escritos usan
  `lossy` o `approximated` y llevan `field`. El informe Markdown que genera
  `--report` contiene los mismos diagnósticos y el plan de archivos; nunca
  contiene valores de `env`/`header` de MCP.
- `--json` emite esos mismos diagnósticos como JSON estructurado, incluido
  `field` cuando existe.

Si la conversión te convence, revisa los archivos de `./converted` y cópialos a
tu proyecto de destino (o convierte directamente con `--out .`).

## Instalación

### Requisitos

**Para ejecutar el binario independiente** (no hacen falta Node.js, npm ni
Bun):

- **Linux:** x86-64 o arm64, glibc 2.28 o superior (Ubuntu 20.04+, Debian 10+,
  Fedora, ...). **Alpine/musl no es compatible**; usa una distribución o
  contenedor basado en glibc, o compila desde el código fuente. Para CPUs
  x86-64 sin AVX2, usa la compilación `linux-x64-baseline`.
- **macOS:** macOS 11 o superior, Apple Silicon (`darwin-arm64`) o Intel
  (`darwin-x64`).
- **Windows:** Windows 10 o superior, x64.

**Para ejecutar el script de instalación:** un shell POSIX más `curl` (o
`wget`), `tar` con soporte de gzip y una herramienta SHA-256 (`sha256sum`,
`shasum` u `openssl`). El script descarga el archivo `.tar.gz`, así que no
necesita `xz`.

**Para compilar o desarrollar:** Docker Engine con `buildx` y `git` (Node, npm
y Bun solo se ejecutan dentro de contenedores). GNU `make` es opcional. Node 24
y npm locales son opcionales para desarrollar directamente en TypeScript.
Consulta [Desarrollo](#desarrollo).

### Script de instalación (Linux y macOS)

```sh
curl -fsSL https://raw.githubusercontent.com/Rubenlagolopez/harness-bridge/main/scripts/install.sh | sh
```

El script detecta tu plataforma, descarga el archivo
`harness-bridge-<platform>.tar.gz` y `SHA256SUMS` de la última
[versión de GitHub](https://github.com/Rubenlagolopez/harness-bridge/releases),
verifica la suma SHA-256, extrae `harness-bridge` y lo instala en
`~/.local/bin` (puedes cambiarlo con `--dir` o `HB_INSTALL_DIR`). Si ese
directorio no está en tu `PATH`, imprime la línea `export PATH=...` que debes
añadir.

Opciones del instalador:

| Opción | Significado |
|---|---|
| `--version <vX.Y.Z>` | Instala una etiqueta de versión concreta (por defecto: la última versión) |
| `--dir <dir>` | Directorio de instalación (por defecto: `$HB_INSTALL_DIR` o `$HOME/.local/bin`) |
| `--dry-run` | Muestra la plataforma, el archivo, la URL y la ruta de instalación resueltos; no descarga nada |
| `-h`, `--help` | Muestra la ayuda |

Variables de entorno útiles: `HB_INSTALL_DIR` (directorio de instalación por
defecto), `HB_REPO` (por defecto `Rubenlagolopez/harness-bridge`), `HB_API_URL` y
`HB_DOWNLOAD_BASE` (para espejos o pruebas).

Ejemplo de simulación sin red:

```text
$ sh scripts/install.sh --dry-run
harness-bridge installer (dry run)
  platform:    linux-x64
  version:     latest (tag resolved from https://api.github.com/repos/Rubenlagolopez/harness-bridge/releases/latest at install time)
  asset:       harness-bridge-linux-x64.tar.gz
  url:         https://github.com/Rubenlagolopez/harness-bridge/releases/download/<tag>/harness-bridge-linux-x64.tar.gz
  checksums:   https://github.com/Rubenlagolopez/harness-bridge/releases/download/<tag>/SHA256SUMS
  install dir: /home/you/.local/bin
  binary:      /home/you/.local/bin/harness-bridge
Dry run: no files were downloaded or installed.
```

### Descarga manual (archivos de publicación)

Cada [versión de GitHub](https://github.com/Rubenlagolopez/harness-bridge/releases)
publica archivos comprimidos, `SHA256SUMS` y `scripts/install.sh`. Cada archivo
contiene un único ejecutable (`harness-bridge`, o `harness-bridge.exe` en
Windows) en la raíz:

| Plataforma / CPU | Archivos de publicación |
|---|---|
| Linux x86-64 (glibc 2.28+) | `harness-bridge-linux-x64.tar.gz`, `harness-bridge-linux-x64.tar.xz` |
| Linux x86-64 sin AVX2 | `harness-bridge-linux-x64-baseline.tar.gz`, `harness-bridge-linux-x64-baseline.tar.xz` |
| Linux arm64 / aarch64 | `harness-bridge-linux-arm64.tar.gz`, `harness-bridge-linux-arm64.tar.xz` |
| macOS Apple Silicon | `harness-bridge-darwin-arm64.tar.gz`, `harness-bridge-darwin-arm64.tar.xz` |
| macOS Intel | `harness-bridge-darwin-x64.tar.gz`, `harness-bridge-darwin-x64.tar.xz` |
| Windows x64 | `harness-bridge-windows-x64.zip` (contiene `harness-bridge.exe`) |

`.tar.gz` es la opción portable por defecto (la que usa el instalador);
`.tar.xz` es una descarga opcional más pequeña para usuarios de Unix que
tengan `xz`. Los ejecutables sin comprimir no se publican como archivos de
release.

Verifica la suma de comprobación antes de ejecutar el binario. Por ejemplo, en
Linux con `sha256sum`:

```sh
curl -LO https://github.com/Rubenlagolopez/harness-bridge/releases/latest/download/SHA256SUMS
curl -LO https://github.com/Rubenlagolopez/harness-bridge/releases/latest/download/harness-bridge-linux-x64.tar.gz
grep ' harness-bridge-linux-x64.tar.gz$' SHA256SUMS | sha256sum -c -
tar -xzf harness-bridge-linux-x64.tar.gz
./harness-bridge --version
```

En macOS usa `shasum -a 256 -c -` en lugar de `sha256sum -c -`. Para `.tar.xz`,
extrae con `tar -xJf harness-bridge-linux-x64.tar.xz`. Mueve `harness-bridge` a
algún directorio de tu `PATH` (por ejemplo `~/.local/bin`).

### Windows

El script de instalación POSIX no es compatible con Windows; instala a mano:

1. Descarga `harness-bridge-windows-x64.zip` y `SHA256SUMS` de la
   [última versión](https://github.com/Rubenlagolopez/harness-bridge/releases/latest).
2. Comprueba que el hash del `.zip` coincide con su línea en `SHA256SUMS` (por
   ejemplo, `certutil -hashfile harness-bridge-windows-x64.zip SHA256`).
3. Extrae el archivo y ejecuta `harness-bridge.exe` (añade su carpeta a tu
   `PATH` para poder llamar a `harness-bridge` desde cualquier terminal).

El ejecutable de Windows todavía no está firmado: consulta
[Binarios sin firma](#binarios-sin-firma).

### Binarios sin firma

Los binarios de las versiones **todavía no están firmados ni notarizados**:

- **Gatekeeper en macOS:** si macOS pone en cuarentena la descarga, elimina el
  atributo de cuarentena: `xattr -d com.apple.quarantine ./harness-bridge`.
- **SmartScreen en Windows:** al ejecutar `harness-bridge.exe`, elige
  **Más información → Ejecutar de todas formas**.

### Verificar el origen de la compilación

A partir de la v0.2.1, cada archivo de la release, `SHA256SUMS` e `install.sh`
incluyen una [atestación de procedencia de GitHub](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations)
firmada (Sigstore, procedencia SLSA). Demuestra que el archivo se compiló a
partir de este repositorio con el flujo de publicación y que no se ha
modificado desde entonces. Verifica una descarga con la CLI de GitHub (versión
2.49 o posterior):

```sh
gh attestation verify harness-bridge-linux-x64.tar.gz --repo Rubenlagolopez/harness-bridge
```

Esto es independiente de la firma de código del sistema operativo: no elimina
los avisos de Gatekeeper o SmartScreen indicados arriba, pero te permite
comprobar el origen del binario antes de saltártelos.

### Desde el código fuente

No necesitas Node.js ni Bun en tu equipo para compilar los binarios de las
versiones: **Docker Engine con `buildx`** (y `git`) es el único requisito.

```sh
git clone https://github.com/Rubenlagolopez/harness-bridge.git
cd harness-bridge
sh scripts/docker.sh bins     # cross-compile 6 binaries + archives into dist/bin/
```

El binario de Linux es `dist/bin/harness-bridge-linux-x64` (consulta
[docs/BUILDING.md](docs/BUILDING.md) para todos los destinos, el contenido de
los archivos, la verificación de sumas y el proceso de publicación).

Si tienes **Node 24 + npm** en local, también puedes ejecutar la CLI en
TypeScript directamente sin Docker:

```sh
npm ci
npx tsx src/cli.ts --version
```

## Conceptos

### Harness, artefactos y la IR canónica

Un **harness** es una herramienta de programación con IA con su propio formato
de configuración en disco (Claude Code, Cursor, GitHub Copilot, OpenCode,
Codex, Gemini CLI, Windsurf/Devin Desktop, Cline, Kiro, Roo Code, Zed, Aider,
Grok —la interfaz de terminal de Cursor— y la disposición genérica `AGENTS.md` +
Agent Skills).

`harness-bridge` nunca convierte directamente del escritor de un harness al de
otro. Toda conversión es:

```text
source harness files  ──read──▶  canonical IR (Bundle)  ──plan──▶  target files + loss report
```

La IR (`src/ir/types.ts`) tiene una lista por tipo de artefacto más
`diagnostics`. Los adaptadores también conservan los campos de origen no
mapeados en `extra[<source harness>]`, que se restauran en las idas y vueltas
dentro del mismo harness (por ejemplo, `claude-code -> claude-code` conserva
campos que ningún campo compartido de la IR modela). Los detalles de formato
están documentados por harness en [`docs/research-final/`](docs/research-final)
y resumidos en [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Tipos de artefacto

| Tipo | Qué es | Archivos habituales |
|---|---|---|
| `instructions` | Guía que se carga siempre para el proyecto o el usuario | `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `CONVENTIONS.md` |
| `rules` | Guía con alcance, activada por globs de archivos, descripción o siempre activa | `.claude/rules/*.md`, `.cursor/rules/*.mdc`, `.github/instructions/*.instructions.md`, `.kiro/steering/*.md`, `.grok/rules/*.md`, `.roo/rules/**` |
| `skills` | Procedimientos reutilizables con descripción y archivos/scripts de apoyo | `.claude/skills/<name>/SKILL.md`, `.agents/skills`, `.opencode/skills`, `.cursor/skills`, `.github/skills`, `.gemini/skills`, `.kiro/skills` |
| `commands` | Prompts que invoca el usuario con marcadores de argumentos/shell/archivo | `.claude/commands/**/*.md`, `.opencode/commands`, `.gemini/commands/*.toml`, `.github/prompts`, `.kiro/prompts`, `.cline/workflows` |
| `agents` | Definiciones de subagentes: prompt de sistema, herramientas, modelo, modo | `.claude/agents/**/*.md`, `.opencode/agents`, `.codex/agents/*.toml`, `.gemini/agents`, `.github/agents`, `.cursor/agents`, `.roomodes` |
| `mcp` | Servidores del Model Context Protocol (stdio/HTTP/SSE) | `.mcp.json`, `opencode.json`, `.codex/config.toml`, `.gemini/settings.json`, `.cursor/mcp.json`, `.grok/config.toml`, `.kiro/settings/mcp.json` |
| `hooks` | Manejadores por eventos (comando/HTTP/prompt) | `.claude/settings.json` `hooks`, `.codex/hooks.json`, `.gemini/settings.json`, `.github/hooks/*.json`, `.cursor/hooks.json`, `.grok/hooks`, `.devin/hooks.v1.json` |
| `permissions` | Reglas de permitir/preguntar/denegar para herramientas y recursos | `.claude/settings.json` `permissions`, `opencode.json` `permission`/`permissions`, `.cursor/permissions.json`, `.gemini/policies/*.toml`, `.devin/config.json` |

### El informe de pérdidas

Cada conversión imprime un informe de pérdidas agrupado por tipo de artefacto.
No se descarta nada en silencio: cada artefacto que falta en el destino y cada
campo que no se puede representar aparece nombrado en un diagnóstico. Los
**niveles** de diagnóstico son `info`, `warn` y `error`; los **códigos** son:

| Código | Significado |
|---|---|
| `dropped` | El elemento completo no tiene equivalente en el destino y no se escribió; los descartes de elemento completo nunca llevan `field`. |
| `lossy` | El elemento se escribió, pero un campo o parte de su significado se perdió o se sustituyó por un texto legible alternativo (por ejemplo, un campo `license`/`timeoutMs` descartado, un marcador no admitido o una restricción de orden); las pérdidas a nivel de campo llevan `field`. |
| `approximated` | El destino tiene un mecanismo parecido, pero no un equivalente exacto (por ejemplo, una regla añadida como sección a un archivo de instrucciones, o un comando convertido en skill solo manual); un campo mapeado solo de forma aproximada también lleva `field`. |
| `unverified` | El campo/formato no se pudo verificar contra el destino (por ejemplo, entradas de instrucciones con glob/URL que se conservan como entradas de configuración sin descargarlas). |
| `model` | Un nombre de modelo se dejó pasar tal cual (verifica que existe en el destino) o no tenía equivalente y se descartó. |
| `parse-error` | Un archivo de origen estaba mal formado y se omitió o se leyó parcialmente; el resto de la conversión continúa. |
| `unsupported-kind` | Reservado en el esquema de la IR para un tipo de artefacto sin comportamiento de adaptador; los adaptadores actuales aplican un fallback o emiten diagnósticos `dropped`/`approximated`. |

Los diagnósticos de un elemento concreto llevan un campo `item` (el nombre
canónico del elemento) para que las herramientas —y la matriz de pruebas—
puedan emparejarlos con exactitud. Las pérdidas a nivel de campo en un
elemento escrito también llevan `field` (por ejemplo `allowedTools`, `license`,
`timeoutMs`, `frontmatter.argument-hint` o grupos clave de configuración como
`settings.$schema`), que la CLI muestra como `[item · field]`; los
diagnósticos `dropped` de un elemento completo no llevan `field`. Usa
`--report <file>` para obtener un informe Markdown (plan de archivos +
diagnósticos), o `--json` para una salida estructurada (ambos incluyen `field`
cuando existe).

### Ámbito: proyecto vs usuario

- `--scope project` (por defecto) lee los archivos del proyecto bajo `--src`
  (por defecto `.`) y escribe los archivos de destino relativos a `--out` (por
  defecto `.`).
- `--scope user` lee los archivos de usuario de `$HOME` (puedes cambiarlo con
  `--src`) y refleja la disposición de usuario **bajo `--out`** —por ejemplo
  `.config/opencode/AGENTS.md`—, así que una conversión de ámbito de usuario
  nunca modifica tu directorio personal real salvo que pases un `--out` que
  apunte ahí.
- `--from auto` detecta el harness de origen con `detect` y falla con código de
  salida `1` si se detectan cero o varios harnesses.

### Fusiones, conflictos y `--force`

- **Destinos de fusión** —archivos de configuración compartidos como
  `opencode.json`, `.mcp.json`, `.claude/settings.json`,
  `.codex/config.toml`, `.gemini/settings.json`, `.cursor/mcp.json`,
  `.cursor/hooks.json`, `.cursor/permissions.json`, `.grok/config.toml`,
  `.devin/*.json`, `.kiro/settings/mcp.json`, `.roo/mcp.json`,
  `.aider.conf.yml` y `.roomodes`— se **fusionan en profundidad clave a clave**
  con el archivo existente. Las claves no relacionadas se conservan. Los arrays
  y los valores primitivos sustituyen a los existentes, salvo `read:` en
  `.aider.conf.yml` (que es aditivo y se deduplica) y `customModes` en
  `.roomodes` (que se empareja por `slug`). Los archivos JSON/JSONC y YAML se
  editan sin reescribirlos: se conservan los comentarios, el orden de las
  claves, la indentación, los finales de línea y las anclas YAML, y solo
  cambian las entradas afectadas. Los comentarios TOML no se pueden conservar:
  un archivo TOML modificado se vuelve a serializar y una línea `NOTE` lo
  indica. Si nada cambia, el archivo queda idéntico byte a byte. Una línea
  `NOTE` nombra también cada lista que pierde entradas tuyas y cada permiso de
  OpenCode que se debilita. Un servidor MCP con otro comando u otra URL se
  sustituye entero, para que tus credenciales no acaben en él. Una fusión que
  eliminaría la única copia de un secreto es un `CONFLICT` sin `--force`; consulta
  [Secretos](#secretos).
- Las carpetas opcionales pueden faltar. Si no se puede listar una carpeta,
  `convert` y `check` indican cuál es y se detienen antes de escribir archivos.
- **Restricciones existentes** como `deny`, `ask` y `disableYoloMode` quedan
  protegidas. Si un cambio eliminaría o desactivaría una, o una regla nueva la
  anularía por completo, se bloquea todo el destino con `CONFLICT` salvo que uses
  `--force`. Mira antes el informe de pérdidas y `check --diff`. Una regla más
  amplia e igual de estricta o más, como `git *` en lugar de `git push *`, la
  conserva. Una regla nueva que solo permite una parte, como `npm test` donde
  preguntas por lo demás, es una excepción y se fusiona. En OpenCode, una `NOTE`
  la nombra.
- Si `--out` es un subdirectorio de `--src`, `convert` y `check` lo omiten
  al leer el origen, incluso si un enlace apunta a él.
- **Convertir en el mismo sitio** (`--out .`, el valor por defecto) puede cambiar
  archivos que el harness de origen también lee, como `AGENTS.md`, y añadir otros
  nuevos, como un `CLAUDE.md` junto a las instrucciones de Copilot; un aviso lo
  indica.
- **Destinos existentes que no son de fusión** se informan como `CONFLICT` y se
  aborta toda la escritura de ese destino (código de salida `1`) salvo que
  pases `--force`.
- **Destinos de fusión existentes mal formados** se tratan como conflictos
  salvo que `--force` los sobrescriba.
- **`--force`** sobrescribe archivos existentes que no son de fusión. Las
  conversiones repetidas con `--force` son idénticas byte a byte (idempotentes).
- **`--dry-run`** sale como la ejecución real: con `1` si se rechazaría algún
  archivo. Pasa el mismo `--force` a ambas.
- Al convertir a **varios destinos en un mismo comando**, los destinos pueden
  planificar la misma ruta (por ejemplo, Codex y Copilot escriben ambos
  `packages/api/AGENTS.md` anidado). El segundo destino informa de un conflicto
  salvo que pases `--force`; consulta la receta multitarget más abajo.

### Reglas de permisos

La misma regla puede abarcar más en otra herramienta: `git push` es un solo
comando en Claude Code y un prefijo en Codex, Gemini CLI, Cursor y Devin, donde
también cubre `git push --force`. Por eso, entre harnesses:

- Una regla `allow` nunca se escribe si permitiría más que en el origen, o si en
  el destino se pierde la regla `ask` o `deny` que la limitaba. Se deja fuera y
  un aviso explica el motivo.
- Las reglas `ask` y `deny` pueden quedar más amplias, y se informa de ello. Si
  quedan más estrechas o se pierden, el aviso dice que eso debilita la
  protección.
- Las reglas se traducen a lo que compara el destino: prefijos, globs o, en Zed,
  expresiones regulares. En Zed, `domain:example.com` se convierte en un patrón
  solo para ese host y sus subdominios, pero Zed no documenta con qué se comparan
  los patrones de `fetch`, así que prueba esas reglas. En OpenCode V2, un `allow`
  cubre el host sin sus subdominios, y `ask` y `deny` cubren toda dirección con ese
  texto; OpenCode V1 no tiene patrones para direcciones web, así que allí la regla
  se descarta.
- Un patrón `allow` de Zed para comandos solo se convierte si un glob dice lo mismo.
  `^npm run .*$` se deja fuera: `*` también abarcaría un salto de línea y un segundo
  comando detrás. `(?s)^npm run( .*)?$` se convierte en `npm run *`.
- Las herramientas que una skill aprueba solo para algunos comandos
  (`Bash(git log *)`) se dejan fuera en Devin, que solo puede aprobarlos todos.

Dentro del mismo harness, las reglas se escriben tal como estaban; en OpenCode,
también en el mismo orden.

Las rutas fijas como `CLAUDE.md` pueden enlazar a archivos normales dentro de
`--src`. Se omiten y se notifican los enlaces al exterior o a nombres sensibles,
los archivos especiales y los que superan 16 MiB. La búsqueda recursiva omite
los enlaces que encuentra.

### Confinamiento al directorio de salida

Las escrituras se limitan a `--out`:

- Todas las rutas planificadas son relativas; los segmentos con `..`, las
  rutas absolutas, los prefijos de unidad de Windows y los bytes NUL se
  rechazan.
- Se rechazan los destinos que sean enlaces simbólicos existentes, y los
  enlaces simbólicos en ancestros que resuelvan fuera de `--out` se detectan
  con `realpath` antes de escribir.
- La configuración que solo existe a nivel global (por ejemplo, los ajustes
  MCP de Cline o los `context_servers` de Zed) se escribe como fragmento en
  `--out/harness-bridge-out/<target>/...`, nunca en archivos fuera de `--out`.
- Los archivos existentes fuera de `--out` nunca se tocan en una fusión.

### Secretos

Los valores de `env`, `environment`, `headers` y `http_headers` de MCP, y los
valores bajo claves con nombres como `api-key`, `token`, `secret`, `password`,
`authorization` o `credential`, se enmascaran como `***` en la salida de
`inspect`, `--dry-run`, `--json` y `--report`, y los mensajes de diagnóstico
nunca los incluyen. Consulta [Seguridad y secretos](#seguridad-y-secretos).

`--secrets` decide qué reciben los archivos de configuración de destino:

| Modo | Secretos literales |
|---|---|
| `copy` (por defecto) | Se copian tal cual |
| `env` | Se sustituyen por la referencia que documenta el destino: `${VAR}`, `${env:VAR}`, `{env:VAR}` o campos de Codex como `bearer_token_env_var`. Los nombres que debes definir se imprimen como líneas `.env` sin valores (`variables` en `--json`) |
| `strip` | Se dejan fuera, con un diagnóstico |

- `env` y `strip` conservan las referencias y los prefijos como `Bearer `.
  Eliminan los secretos literales de los valores por defecto en `${KEY:-abc}`,
  `${env:KEY:-abc}` y `{env:KEY:-abc}`, incluso para ajustes como `TZ`.
- Si un destino no documenta sintaxis de variables, `env` deja fuera el valor y
  lo avisa: todo en Cline, Roo Code y Zed, las cabeceras de Grok y la mayoría de
  servidores MCP definidos dentro de un archivo de agente.
- Un valor de `env` de MCP conserva su clave como nombre de variable; los demás
  reciben `MCP_<SERVIDOR>_<CAMPO>`. Dos valores distintos nunca comparten nombre.
- Todo valor literal de `env` o de una cabecera cuenta como secreto, salvo
  booleanos, números cortos y ajustes estándar como `PATH` o `Content-Type`.
- Los secretos en comandos, argumentos, URL, reglas de permisos, scripts y texto se
  avisan, pero no se reescriben, porque ningún harness documenta una referencia
  segura en todos ellos. Ahí un valor se reconoce por su forma (`Bearer x`,
  `TOKEN=x`, `--token x`, `?token=x`, una contraseña en una dirección, formatos de
  token conocidos) y, salvo en una dirección, solo si contiene un dígito.
- Una fusión nunca borra un literal antiguo de un archivo de destino existente.
  Una línea `NOTE` nombra cada clave que aún contiene uno.
- Ninguna fusión elimina la única copia de un secreto sin `--force`, en ningún modo:
  ni en los archivos de origen (Copilot y Claude Code comparten `.mcp.json`), ni en
  un destino donde el valor pasaría a ser una referencia o el servidor, otro. Si el
  origen tiene un valor nuevo para el mismo campo del mismo servidor, es una
  actualización, y una `NOTE` la nombra.

Usa el mismo modo en `check` y `convert`, o ponlo en el archivo de configuración.

### Windows y macOS

- Los archivos de texto conservan sus finales de línea. Una copia de trabajo con
  CRLF no es una diferencia para `check`. `harness-bridge` nunca añade CRLF a un
  script.
- Los nombres que Windows no admite (`aux.md`, `a:b.md`, un punto final) son un
  error allí y una `NOTE` en los demás sistemas. Los archivos cuyos nombres solo
  difieren en mayúsculas reciben una `NOTE`; en un sistema de archivos que los
  trata como uno solo, no se escribe nada.
- Windows no tiene bit de ejecución, así que `check` no lo compara allí. Los
  comandos y scripts de hooks no se traducen de `sh` a PowerShell.
- `--scope user` usa tu directorio personal: `USERPROFILE` en Windows y `HOME` en
  los demás. Zed y Devin guardan sus archivos de usuario en `%APPDATA%` en
  Windows, lo que no está soportado; un aviso lo indica.

## Harnesses compatibles

La matriz siguiente se genera a partir de `harness-bridge list --json` (ejecuta
`harness-bridge list` para ver la misma tabla en la terminal). `full` = todos
los campos de la IR de ese tipo se leen y escriben; `partial` = compatible con
campos/transportes con pérdida documentados; `none` = no es nativo (hay un
fallback documentado o se descarta con diagnósticos).

<!-- generated:support (npm run docs:notes) -->

| ID del harness | Nombre visible | Estado | instructions | rules | skills | commands | agents | mcp | hooks | permissions |
|---|---|---|---|---|---|---|---|---|---|---|
| `claude-code` | Claude Code | active | full | full | full | full | partial | partial | partial | full |
| `opencode` | OpenCode | active | full | none | partial | full | partial | partial | none | partial |
| `codex` | Codex | active | full | none | partial | partial | partial | partial | partial | partial |
| `gemini-cli` | Gemini CLI | active | full | none | partial | partial | partial | partial | partial | partial |
| `copilot` | GitHub Copilot | active | full | partial | partial | partial | partial | partial | partial | none |
| `cursor` | Cursor | active | full | full | partial | none | partial | partial | partial | partial |
| `grok` | Grok (Cursor Terminal UI) | active | full | partial | partial | none | partial | partial | partial | partial |
| `windsurf` | Windsurf / Devin Desktop | active | full | full | partial | partial | partial | partial | partial | full |
| `cline` | Cline | active | full | full | partial | partial | none | partial | partial | none |
| `kiro` | Kiro | active | full | full | partial | partial | partial | partial | partial | none |
| `roo-code` | Roo Code (archived) | archived | full | partial | partial | partial | partial | partial | none | none |
| `zed` | Zed | active | partial | none | partial | none | partial | partial | none | partial |
| `aider` | Aider | active | full | none | none | none | none | none | none | none |
| `agents-md` | AGENTS.md + Agent Skills (generic) | active | full | none | partial | none | none | none | none | none |

<!-- /generated:support -->

Los 14 adaptadores están implementados, cada uno con su fixture en
`test/fixtures/<slug>/`; las pruebas de ida y vuelta, matriz y golden cubren
automáticamente todos los pares origen×destino.

### Notas por harness

Lo que una conversión desde Claude Code pierde en cada destino. Esta tabla sale
de ejecutar los adaptadores (`harness-bridge explain`): muestra lo que hacen, no
lo que deberían hacer. Para otro origen, o para ver los motivos, ejecuta
`harness-bridge explain --from <id> --to <id>`.

<!-- generated:losses (npm run docs:notes) -->

| Hacia | Se pierde | Aproximado | El resto llega sin |
|---|---|---|---|
| `opencode` | hooks | rules, agents, permissions | **skills**: `arguments`, `paths`, `disableModelInvocation`, `allowedTools` y marcadores; **commands**: `arguments`, `argumentHint`, `allowedTools` y contenido de archivos; **mcp**: `headersHelper`, `oauth.authServerMetadataUrl` y servidores SSE |
| `codex` | – | rules, commands, permissions | **skills**: `arguments`, `paths`, `allowedTools`, `license`, `compatibility`, `metadata` y marcadores; **agents**: `tools` y `disallowedTools`; **mcp**: `oauth.authServerMetadataUrl` y servidores SSE; **hooks**: hooks de prompt, hooks HTTP, `notification` y `fileSave` |
| `gemini-cli` | – | rules, permissions | **skills**: `arguments`, `paths`, `allowedTools`, `license`, `compatibility`, `metadata`, `disableModelInvocation` y marcadores; **commands**: `arguments`, argumentos con nombre, argumentos posicionales, `argumentHint`, `model`, `agent` y `allowedTools`; **agents**: `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl` y `headersHelper`; **hooks**: hooks de prompt, hooks HTTP, `subagentStart`, `subagentStop` y `fileSave` |
| `copilot` | permissions | rules, commands | **skills**: `arguments`, `paths`, `compatibility`, `metadata` y marcadores; **agents**: `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl`, `oauth.scopes`, `headersHelper`, `timeoutMs` y servidores SSE; **hooks**: `fileSave` |
| `cursor` | – | commands, permissions | **skills**: `arguments`, `allowedTools`, `license`, `compatibility` y marcadores; **agents**: `tools` y `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl`, `headersHelper` y `timeoutMs`; **hooks**: hooks HTTP y `notification` |
| `grok` | – | rules, commands, permissions | **skills**: `arguments` y marcadores; **agents**: `tools` y `disallowedTools`; **mcp**: `headersHelper` y `oauth`; **hooks**: hooks de prompt y `fileSave` |
| `windsurf` | – | rules, commands, permissions | **skills**: `arguments`, `paths`, `license`, `compatibility`, `metadata` y marcadores; **agents**: `disallowedTools`; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl`, `headersHelper` y `timeoutMs`; **hooks**: hooks HTTP, `subagentStart`, `subagentStop`, `notification` y `fileSave` |
| `cline` | agents, permissions | instructions, commands, mcp | **skills**: `arguments`, `paths`, `allowedTools`, `disableModelInvocation`, `license`, `compatibility`, `metadata` y marcadores; **hooks**: `timeoutMs`, hooks de prompt, hooks HTTP, `matcher`, `subagentStart`, `subagentStop`, `notification` y `fileSave` |
| `kiro` | permissions | agents | **skills**: `arguments`, `paths`, `allowedTools`, `disableModelInvocation`, salida de shell y contenido de archivos; **commands**: `arguments`, `description`, `argumentHint`, `model`, `agent`, `allowedTools`, salida de shell y contenido de archivos; **mcp**: `oauth.callbackPort`, `oauth.authServerMetadataUrl` y `headersHelper`; **hooks**: hooks HTTP, `subagentStart` y `notification` |
| `roo-code` | hooks, permissions | instructions, rules | **skills**: `arguments`, `paths`, `allowedTools`, `disableModelInvocation`, `license`, `compatibility`, `metadata` y marcadores; **commands**: `arguments`, `model`, `agent`, `allowedTools` y marcadores; **agents**: `disallowedTools` y `model`; **mcp**: `headersHelper` y `oauth` |
| `zed` | hooks | instructions, rules, commands, permissions | **skills**: `arguments`, `paths`, `allowedTools`, `license`, `compatibility`, `metadata` y marcadores; **agents**: `model`; **mcp**: `headersHelper` y `oauth` |
| `aider` | agents, mcp, hooks, permissions | instructions, rules, skills, commands | – |
| `agents-md` | agents, mcp, hooks, permissions | rules, commands | **skills**: `arguments`, `paths`, `disableModelInvocation` y marcadores |

<!-- /generated:losses -->

*Se pierde*: no llega nada de ese tipo. *Aproximado*: llega en otra forma, como
las reglas convertidas en secciones de `AGENTS.md`, o solo en parte, como las
reglas de permisos que el destino no puede expresar. Los *marcadores*, como
`$ARGUMENTS`, quedan como palabras normales que nada rellena.

Dónde están los archivos, y lo que la tabla no puede decir, con las referencias
de formato en `docs/research-final/`:

- **`claude-code`** ([referencia](docs/research-final/claude-code.md)) —
  instrucciones `CLAUDE.md`, `.claude/CLAUDE.md` y archivos
  anidados (`@imports` se conservan como texto salvo con `--expand-imports`;
  `CLAUDE.local.md` es privado y no se escribe para otros harnesses); reglas
  `.claude/rules/**/*.md` con `paths`; skills
  `.claude/skills/<name>/SKILL.md` más archivos de apoyo (`paths`,
  `allowedTools`, `disableModelInvocation`, `license`, `compatibility`,
  `metadata`; los campos no mapeados van en `extra`); comandos
  `.claude/commands/**/*.md` con marcadores normalizados; agentes
  `.claude/agents/**/*.md`; MCP `.mcp.json` (stdio/HTTP/SSE; `ws` se
  descarta); hooks `.claude/settings.json` con manejadores de
  comando/HTTP/prompt (`mcp_tool` y `agent` se descartan); permisos
  allow/ask/deny. El MCP de ámbito de usuario (`~/.claude.json`), los plugins y
  los workflows dinámicos no se leen.
- **`opencode`** ([referencia](docs/research-final/opencode.md)) — **formato de
  configuración V1 por defecto** (para el estable `opencode-ai@1.19.6`); pasa
  `--opencode-config v2` para emitir V2 (`mcp.servers`, `permissions[]`,
  frontmatter de agentes V2). La lectura acepta ambos dialectos. Instrucciones
  `AGENTS.md` raíz/anidado más el fallback `CLAUDE.md` por directorio y las
  entradas `instructions` de la configuración (los archivos locales se leen;
  los globs/URLs se conservan como `unverified` con cuerpo vacío); las reglas
  no tienen formato nativo y pasan a archivos `AGENTS.md` anidados o secciones
  (aproximado); skills `.opencode/skills`; comandos
  `.opencode/commands` con marcadores expandidos (`@path` se sustituye por
  texto legible, con pérdida); agentes `.opencode/agents` (mapa `permission` en
  V1 o array `permissions` en V2); MCP en `opencode.json` (`mcp.<name>` en V1,
  `mcp.servers` en V2); los hooks no tienen formato
  declarativo; permisos mapeados al objeto `permission` de V1 o al array
  ordenado de V2 con diagnósticos de orden. Si ya existe
  `opencode.jsonc`, se fusiona en él en lugar de crear un `opencode.json`; si
  existen ambos, se usa `opencode.jsonc`.
- **`codex`** ([referencia](docs/research-final/codex.md)) — instrucciones
  `AGENTS.md` / `AGENTS.override.md` raíz/anidado y nombres alternativos
  configurados; reglas como fallback en secciones de `AGENTS.md`; skills
  `.agents/skills` con archivos de apoyo y `agents/openai.yaml` opcional; los
  obsoletos `.codex/prompts/*.md` se leen como comandos y se escriben como
  skills; agentes `.codex/agents/*.toml`; MCP `[mcp_servers.*]` en
  `.codex/config.toml` (fusión profunda); hooks `.codex/hooks.json` y `[hooks]`
  en la configuración; permisos Starlark experimentales `.rules` con
  `prefix_rule`, mejor esfuerzo.
- **`gemini-cli`** ([referencia](docs/research-final/gemini-cli.md)) —
  instrucciones `GEMINI.md` (anidado/configurado/usuario
  `~/.gemini/GEMINI.md`); reglas como fallback; skills `.gemini/skills`; comandos
  `.gemini/commands/**/*.toml` con marcadores `{{args}}`/`!{cmd}`/`@{file}`;
  agentes `.gemini/agents/*.md`; MCP `.gemini/settings.json` `mcpServers`;
  hooks manejadores de comando en `settings.json`; políticas
  `.gemini/policies/*.toml` mejor esfuerzo más `tools.allowed`.
- **`copilot`** ([referencia](docs/research-final/github-copilot.md)) —
  instrucciones `.github/copilot-instructions.md`, `AGENTS.md` anidado y
  `CLAUDE.md`/`GEMINI.md` en la raíz; reglas
  `.github/instructions/*.instructions.md` (`applyTo`); skills
  `.github/skills/<name>/SKILL.md`; los comandos se leen de los obsoletos
  `.github/prompts/*.prompt.md` y por defecto se escriben como skills solo
  manuales (`disable-model-invocation: true`), con `--legacy-prompts` para
  escribir en su lugar los archivos de prompt obsoletos; agentes
  `.github/agents/*.agent.md`; MCP portable `.mcp.json` (lee
  `.github/mcp.json` y `.vscode/mcp.json`); hooks `.github/hooks/*.json` (hooks
  de prompt solo en `sessionStart`); no hay un archivo portable de
  permisos.
- **`cursor`** ([referencia](docs/research-final/cursor.md)) — instrucciones
  `AGENTS.md` raíz/anidado (`CLAUDE.md` se lee como entrada; el antiguo
  `.cursorrules` solo se lee); reglas `.cursor/rules/**/*.mdc` (modos de
  activación always/glob/model/manual); skills `.cursor/skills` (incluido
  `paths`); comandos migrados a skills solo manuales; agentes
  `.cursor/agents/*.md`; MCP `.cursor/mcp.json`; hooks `.cursor/hooks.json`;
  permisos `.cursor/permissions.json`, que solo tiene listas de lo permitido
  (`terminalAllowlist`, `mcpAllowlist`).
- **`grok`** ([referencia](docs/research-final/cursor.md), secciones Terminal
  UI) — disposición de la interfaz de terminal de Cursor: instrucciones
  `AGENTS.md`; reglas `.grok/rules/*.md`; skills `.grok/skills` (`paths`
  admitido); comandos a skills solo manuales; agentes `.grok/agents/*.md`; MCP
  `.grok/config.toml` `mcp_servers` (fusión profunda TOML); hooks
  `.grok/hooks/*.json`; permisos en la tabla `permission` de
  `.grok/config.toml`.
- **`windsurf`** ([referencia](docs/research-final/windsurf.md)) — Windsurf es
  Devin Desktop: lee el antiguo `.windsurf/` y el actual `.devin/` más
  `AGENTS.md`/archivos de instrucciones, y siempre escribe la disposición
  actual `.devin/` (`.devin/rules/*.md`, `.devin/skills`, `.devin/agents`,
  `.devin/mcp_config.json`, `.devin/hooks.v1.json`, permisos en
  `.devin/config.json`). Las rutas antiguas `.windsurf/` son de solo lectura;
  los antiguos workflows de Cascade se convierten en skills solo manuales.
- **`cline`** ([referencia](docs/research-final/cline.md)) — disposición
  actual `.cline/` más lecturas del antiguo `.clinerules/`: instrucciones
  `AGENTS.md`, reglas `.cline/rules/*.md` (`paths`), skills `.cline/skills`,
  workflows `.cline/workflows/*.md`, hooks como archivos ejecutables en
  `.cline/hooks/` (se escriben con modo `0755`). Los agentes no tienen esquema
  documentado; MCP solo existe a nivel global y se escribe como
  `harness-bridge-out/cline/cline_mcp_settings.snippet.json` bajo `--out`.
- **`kiro`** ([referencia](docs/research-final/kiro.md)) — instrucciones
  `AGENTS.md` raíz/anidado; reglas `.kiro/steering/*.md` (`inclusion`,
  `fileMatchPattern`); skills `.kiro/skills` (los marcadores se conservan con
  una nota de sustitución solo para la CLI); comandos `.kiro/prompts/*.md`;
  agentes `.kiro/agents/*.md` o `.json`; MCP `.kiro/settings/mcp.json`; hooks
  `.kiro/hooks/*.json`.
- **`roo-code`** ([referencia](docs/research-final/roo-code.md)) — archivado el
  2026-05-15; cada plan emite un diagnóstico de aviso. Instrucciones
  `AGENTS.md`; reglas `.roo/rules/**`; skills `.roo/skills`; comandos
  `.roo/commands/**/*.md`; agentes `.roomodes` en YAML/JSON con modos
  personalizados; MCP `.roo/mcp.json`.
- **`zed`** ([referencia](docs/research-final/zed.md)) — las instrucciones son
  una lista de primera coincidencia (`.rules`, `AGENTS.md`, ...; parcial);
  reglas como fallback; skills `.agents/skills`; comandos a skills solo
  manuales; agentes `agent.profiles` en `.zed/settings.json` (solo
  herramientas/modelo/nombre, sin campo de prompt/persona); MCP
  `context_servers` escrito como fragmento en `harness-bridge-out/zed/`;
  permisos `agent.tool_permissions`.
- **`aider`** ([referencia](docs/research-final/aider.md)) — instrucciones
  `CONVENTIONS.md` más `read:` en `.aider.conf.yml`; el resto de claves de
  configuración se conservan en `extra` y se fusionan de vuelta; reglas, skills
  y comandos se añaden a `CONVENTIONS.md` como secciones siempre activas.
- **`agents-md`** ([referencia](docs/research-final/standards.md)) — genérico:
  instrucciones `AGENTS.md` raíz/anidado y `.agents/skills/<name>/SKILL.md`
  (campos estándar); reglas como fallback en secciones de `AGENTS.md`; comandos
  como fallback a Agent Skills.

### Resumen de fallbacks

- **rules** → se añaden al archivo principal de instrucciones como secciones
  con el alcance glob explicado en prosa, o como `AGENTS.md` anidado para
  prefijos de directorio simples; `approximated`.
- **commands** → skills solo manuales (`disable-model-invocation: true` donde se
  admite) con diagnósticos de aproximación y pérdida.
- **agents** → una skill o descartados con un diagnóstico por destino.
- **hooks / permissions** → descartados con diagnósticos; `harness-bridge`
  nunca fabrica código de plugins ni hooks.
- **servidores MCP desactivados** → se dejan fuera con un aviso cuando la
  entrada del servidor no tiene forma de desactivarlo (Claude Code, Copilot,
  Cursor, Gemini CLI, Grok), para que nunca salgan activados. `check` tiene en
  cuenta `disabledMcpjsonServers` en los dos archivos de ajustes de Claude,
  `mcp.excluded` de Gemini y las entradas V1 y V2 de OpenCode en JSON y JSONC.
  Si la fusión prevista deja un servidor activado, un aviso lo nombra y `check`
  sale con `1`. Un cambio pendiente en el ajuste de desactivación cuenta como
  diferencia de archivo. También se avisa de los hooks que siguen activados.
- **configuración solo global** →
  `harness-bridge-out/<target>/<file>.snippet.json` bajo `--out` con una nota
  en el informe.

## Referencia de la CLI

```text
harness-bridge <command> [options]

Commands:
  list    [--json]
  detect  [dir] [--json]
  inspect --from <id|auto> [--src <dir>] [--scope project|user] [--json]
  convert --from <id|auto> --to <id[,id...]> [options]
  check   --from <id|auto> --to <id[,id...]> [--diff] [options]
  explain --from <id> --to <id[,id...]> [--kinds <kinds>] [--json]
  validate --for <id> [dir] [--json]
  init    [dir] [--from <id>] [--to <ids>] [--force]
```

### `list`

Lista todos los adaptadores de harness y su matriz de compatibilidad.
`list --json` emite `[{ id, displayName, status, supports }]`, con `supports`
para cada uno de los ocho tipos de artefacto.

### `detect [dir]`

Muestra qué configuraciones de harness existen en `dir` (por defecto `.`).
Imprime `(none)` si no detecta ninguna (código de salida `0`). `detect --json`
emite `{ dir, detected: [{ id, displayName, status }] }`.

### `inspect --from <id|auto>`

Lee una configuración de harness y vuelca la IR canónica. Usa `--src <dir>`
(por defecto `.`; `$HOME` con `--scope user`), `--scope project|user` y
`--json` para una salida legible por máquina. Los valores de `env`/`header` de
MCP se enmascaran tanto en la salida de texto como en la JSON.

### `convert --from <id|auto> --to <id[,id...]>`

Convierte de un harness a uno o varios harnesses de destino e imprime o escribe
el resultado y el informe de pérdidas.

| Opción | Significado |
|---|---|
| `--from <id>` | ID del harness de origen, o `auto` para detectarlo (obligatorio salvo que esté en el [archivo de configuración](#archivo-de-configuración)) |
| `--to <ids>` | ID del harness de destino o lista separada por comas (obligatorio salvo que esté en el archivo de configuración) |
| `--via <ids>` | Pasa antes por otros harnesses: `--via cursor` ejecuta `--from` → Cursor → `--to`. Repetible o separado por comas. Las pérdidas se suman y el informe nombra el paso de cada una; ver [docs/CHAINING.md](docs/CHAINING.md) |
| `--src <dir>` | Directorio de origen (por defecto `.`; `$HOME` cuando `--scope user`) |
| `--out <dir>` | Directorio de salida (por defecto `.`) |
| `--kinds <kinds>` | Subconjunto separado por comas de `instructions`, `rules`, `skills`, `commands`, `agents`, `mcp`, `hooks`, `permissions` (por defecto todos) |
| `--scope <scope>` | `project` (por defecto) o `user` |
| `--dry-run` | Imprime el plan de archivos enmascarado y los diagnósticos, con los nombres de archivo que se usarían de verdad (por ejemplo, un `opencode.jsonc` existente); no escribe nada (si se pide `--report`, el archivo de informe sí se escribe). Sale con `1` si la ejecución real rechazaría algún archivo |
| `--force` | Permite sobrescrituras y fusiones que podrían debilitar restricciones o eliminar secretos |
| `--no-validate` | Escribe los archivos sin comprobarlos con el formato documentado del destino; la salida, `--json` y `--report` lo indican. No es una clave del archivo de configuración, para que un repositorio no pueda desactivar la comprobación por ti |
| `--opencode-config <v>` | Dialecto de configuración de OpenCode: `v1` (por defecto) o `v2`; los valores no válidos salen con `2` |
| `--legacy-prompts` | Solo Copilot: escribe los comandos como archivos de prompt obsoletos `.github/prompts/*.prompt.md` en lugar de skills solo manuales (`--no-legacy-prompts` anula el ajuste de la configuración) |
| `--secrets <mode>` | Qué reciben los archivos de destino en lugar de los secretos literales de MCP: `copy` (por defecto), `env` o `strip`; consulta [Secretos](#secretos) |
| `--copy-hook-scripts` | Copia los scripts que ejecutan los hooks a la carpeta de hooks del destino; consulta [Scripts de hooks](#scripts-de-hooks) (`--no-copy-hook-scripts` anula el ajuste de la configuración) |
| `--config <file>` / `--no-config` | Usa otro archivo de configuración, o ninguno |
| `--model-map <entradas>` | Sustituye nombres de modelo: `"sonnet=claude-sonnet-5-5,codex:opus=<modelo>"` (repetible; `<id de harness>:` limita la entrada a un destino; las entradas mal formadas o repetidas salen con `2`) |
| `--expand-imports` | Inserta el contenido de los imports `@ruta` de las instrucciones en los destinos que no tienen imports (ver abajo) |
| `--report <file>` | Escribe el informe Markdown (plan de archivos y diagnósticos, sin valores secretos). Usa un archivo aparte. Si la ruta coincide con una entrada, la configuración cargada o una salida prevista, o su nombre se lee como configuración, la ejecución se detiene antes de escribir, incluso con `--force` |
| `--json` | Imprime JSON legible por máquina con los secretos enmascarados |
| `-h`, `--help` | Muestra la ayuda del comando |

Opciones globales: `-V, --version` imprime la versión y `-h, --help` muestra la
ayuda.

Antes de escribir, `convert` comprueba cada archivo que va a dejar, incluido el
resultado de fusionar con el tuyo, con el formato documentado del destino (ver
[`validate`](#validate---for-id-dir)). Un error detiene ese destino y no se
escribe nada de él. Los problemas que ya estaban en tu archivo solo dan un aviso.
Si una comprobación no es correcta para tu versión de la herramienta,
`--no-validate` las omite todas.

#### Scripts de hooks

Por defecto solo se avisa de los scripts a los que se refiere un hook. Con
`--copy-hook-scripts`, los scripts que un comando ejecuta mediante una ruta
relativa al proyecto (`.claude/hooks/lint.sh`,
`python3 "$CLAUDE_PROJECT_DIR"/scripts/x.py`) se copian a la carpeta de hooks del
destino, por ejemplo `.cursor/hooks/` o `.github/hooks/scripts/`. En el comando
solo cambia esa ruta, y se conserva el bit de ejecución.

- **Revisa cada script copiado.** Los harnesses envían entradas distintas a los
  hooks y esperan otras salidas y códigos de salida; los scripts no se adaptan.
- No se copian, pero se avisa: archivos fuera del directorio de origen (también
  mediante un enlace simbólico), archivos que podrían contener secretos,
  binarios, archivos de más de 1 MiB, los que coinciden con `ignore` y scripts
  que usan archivos vecinos. En esos casos el comando conserva su ruta original.
- Solo se copian las rutas que el comando ejecuta claramente, no sus argumentos
  ni lo que haya dentro de `bash -c '...'`. Los hooks de usuario nunca se copian.
- Los scripts con el mismo nombre y contenido comparten una copia; los distintos
  reciben un sufijo. Los archivos existentes necesitan `--force`, como siempre.

### `check --from <id|auto> --to <id[,id...]>`

Calcula lo que escribiría `convert` y lo compara con los archivos del disco. No
escribe nada (salvo el archivo de `--report`, si lo pides), así que sirve para
vigilar un repositorio que guarda los archivos de varios harnesses:

```sh
harness-bridge check --from claude-code --to opencode --diff
```

Acepta las opciones de `convert` excepto `--dry-run`, `--force` y
`--no-validate`, y además
`--diff`. El código de salida `0` significa sincronizado, `1` diferencias o un
error y `2` uso incorrecto. Cada archivo recibe un estado:

| Estado | Significado |
|---|---|
| `ok` | `convert` dejaría el archivo como está. Una configuración compartida está `ok` cuando fusionar no cambia nada, contenga lo que contenga además |
| `MISSING` | El archivo no existe |
| `CHANGED` | El contenido es distinto o el bit de ejecución es incorrecto (no se comprueba en Windows) |
| `BLOCKED` | `convert` no podría escribirlo, por ejemplo porque es un enlace simbólico |

- `--diff` imprime un diff unificado desde el archivo del disco hasta lo que
  escribiría `convert`. Los secretos se enmascaran en ambos lados; si solo
  cambia un secreto, el diff nombra su clave. Un archivo que no se puede
  analizar y podría contener secretos solo se nombra, igual que los binarios y
  los de más de 2 MB. Los diffs largos se cortan.
- Con varios destinos, una ruta que escriben más de uno se compara con lo que
  deja el último, como tras `convert --force`.
- No se detectan los artefactos que borraste del origen: `check` no sabe qué
  archivos existentes proceden de una conversión anterior.

### `explain --from <id> --to <id[,id...]>`

Muestra qué conserva, aproxima y pierde una conversión, y por qué, sin necesitar
ningún archivo. Sirve para elegir un destino:

```text
$ harness-bridge explain --from claude-code --to codex,cursor --kinds rules,mcp
       codex         cursor
rules  approximated  kept
mcp    partly kept   partly kept

claude-code -> codex
  rules         approximated
    ~ always, by-description, by-hand: Rule 'always' has no native rule format in codex; ...
  mcp           partly kept
    = http-server, stdio-server; with transport, url, headers, command, args, env
    ~ timeoutMs: MCP server 'http-server' timeoutMs mapped to Codex tool_timeout_sec (30s)
    - sse-server: Codex supports only stdio and Streamable HTTP MCP transports; ...
...
```

La respuesta sale de los adaptadores: un proyecto inventado que usa todos los
campos comunes pasa por una conversión real, en memoria y en un directorio
temporal. No cubre los ajustes que solo tiene un harness; `convert --dry-run`
los muestra para tus propios archivos. OpenCode se explica en su formato V1, el
predeterminado.

### `validate --for <id> [dir]`

Comprueba los archivos de un harness en `dir` (por defecto `.`) con su formato
documentado: sintaxis de JSON, TOML, YAML y frontmatter, claves obligatorias,
tipos y valores conocidos. Funciona sin conexión y nunca imprime un valor de un
archivo.

| Nivel | Significado | Código de salida |
|---|---|---|
| `ERROR` | Está documentado que la herramienta rechaza o ignora el archivo o la entrada, falta una clave obligatoria o una clave documentada de un archivo de configuración tiene un tipo incorrecto (en el frontmatter es un `WARN`, porque sus lectores son tolerantes) | `1` |
| `WARN` | Una clave o un valor que la documentación no incluye. Las herramientas cambian más rápido que este programa, así que nunca es un error | `0` |
| `INFO` | Obsoleto o sin efecto, o una clave desconocida donde sabemos que nuestras notas están incompletas | `0` |

Cada línea termina con el lugar de [docs/research-final](docs/research-final) que
lo dice. No se comprueban los archivos sin esquema: instrucciones, `.rules` de
Codex, scripts de hooks, workflows de Cline y prompts de Kiro.

### Archivo de configuración

`convert` y `check` leen sus valores por defecto de `.harness-bridge.json` o
`.harness-bridge.jsonc` en el directorio actual (tener ambos es un error). Los
dos admiten comentarios y comas finales. Los comandos imprimen el archivo que
usan (por stderr con `--json`) y las opciones de la línea de comandos tienen
prioridad.

```jsonc
{
  "from": "claude-code",                     // o "auto"
  "to": ["opencode", "copilot"],
  "kinds": ["skills", "commands", "mcp"],    // por defecto: todos
  "scope": "project",
  "src": ".",
  "out": ".",
  "options": {
    "copilot": { "legacyPrompts": false },
    "opencode": { "configVersion": 1 }       // 1 o 2
  },
  "modelMap": { "sonnet": "claude-sonnet-5-5" },
  "expandImports": false,
  "secrets": "copy",                         // o "env", "strip"
  "copyHookScripts": false,
  "ignore": [".claude/rules/private/**", "mcp:internal-*"],
  "rename": { "skills": { "deploy": "ship" } }
}
```

- `src` y `out` son relativos al archivo de configuración y no pueden salir de
  su directorio, tampoco mediante enlaces simbólicos. Sin ellos se aplican los
  valores por defecto de las opciones.
- `ignore` deja fuera artefactos del origen e informa de cada uno como `info`.
  Cada entrada es un glob de ruta (`*`, `**`, `?`; un directorio incluye su
  contenido) o `<tipo>:<glob del nombre>`; los hooks se nombran por su evento, como
  en el informe (`hooks:preToolUse`).
  Selecciona artefactos, no partes de un archivo: para dejar fuera los permisos
  usa `kinds`.
- `rename` asigna nombres nuevos a `rules`, `skills`, `commands`, `agents` y
  `mcp`. Se actualizan las reglas de permisos y listas de herramientas que
  nombran un servidor MCP renombrado y los comandos que nombran un agente
  renombrado; el texto de los prompts no cambia. Que dos elementos acaben con el
  mismo nombre es un error.
- Las entradas de `ignore` y `rename` que no coinciden con nada imprimen un
  `WARNING`.
- Las claves desconocidas, los tipos incorrectos y las rutas no seguras son
  errores de uso (salida `2`) que nombran la clave. No hay clave para `--force`.
- `modelMap` y `expandImports` hacen lo mismo que `--model-map` y
  `--expand-imports`. Las entradas de `--model-map` tienen prioridad sobre las
  del archivo, una a una, y `--no-expand-imports` desactiva la segunda.
- `"scope": "user"` también necesita `--scope user` en la línea de comandos,
  salvo que se indique `src`: la configuración de un repositorio no puede
  decidir por sí sola leer tu carpeta personal.
- El archivo solo contiene datos. No hay configuración `.ts`/`.js` a propósito:
  ejecutar código de un repositorio solo para convertir sus archivos sería un
  riesgo de seguridad.

### `init [dir]`

Detecta los harnesses de `dir` (por defecto `.`) y escribe un
`.harness-bridge.jsonc` inicial comentado, sin hacer preguntas. `--from` y
`--to` sustituyen a la detección. Un archivo de configuración existente solo se
sobrescribe con `--force`.

Los **nombres de modelo** se escriben tal cual salvo que `--model-map` tenga una
entrada para el nombre exacto de origen. Se aplica a comandos, agentes y skills
en los destinos que tienen un campo de modelo, y cada sustitución aparece en el
informe. No hay una tabla de alias incorporada.

Los **imports de instrucciones** (`@docs/style.md` en `CLAUDE.md`, `GEMINI.md` o
las instrucciones de Copilot) se quedan como texto por defecto: no se pierde
nada, pero en la mayoría de los destinos solo queda una ruta. `--expand-imports`
pone en su lugar el contenido del archivo; la copia ya no sigue al original, así
que cada una aparece en el informe como `approximated`. Los destinos Claude Code
y Gemini CLI conservan sus imports. Nunca se insertan archivos fuera de `--src`,
archivos que puedan contener secretos (`.env`, claves, credenciales), archivos
binarios, ciclos ni archivos inexistentes: el texto se queda y el informe dice
por qué. Límites por archivo de instrucciones: la profundidad de imports del
harness de origen (Claude Code 4, Gemini CLI 5), 100 archivos y 1 MiB.

### Códigos de salida

| Código de salida | Significado |
|---|---|
| `0` | Éxito, aunque haya avisos (diagnósticos lossy/approximated/dropped) |
| `1` | Error de ejecución/E/S (por ejemplo, un `--src` inexistente, o `--from auto` con cero o varios harnesses detectados), un diagnóstico de nivel error, conflictos/errores de escritura (con `--dry-run`, también los que tendría la ejecución real), un archivo que no sería válido, diferencias encontradas por `check` o un error encontrado por `validate` |
| `2` | Uso incorrecto: comando, ID de harness, tipo, ámbito u opción desconocidos, falta una opción obligatoria, una cadena de `--via` convierte un harness en sí mismo o el archivo de configuración no es válido |

Ejemplos:

```sh
harness-bridge list
harness-bridge list --json
harness-bridge detect test/fixtures/claude-code
harness-bridge inspect --from claude-code --src test/fixtures/claude-code --json
harness-bridge convert --from auto --to opencode,agents-md --force \
  --src test/fixtures/claude-code --out /tmp/out --kinds instructions,skills
harness-bridge convert --from claude-code --to opencode --opencode-config v2 \
  --src test/fixtures/claude-code --out /tmp/out-v2 --dry-run --report /tmp/report.md
```

## Recetas

Todos los comandos siguientes se ejecutaron con los fixtures incluidos en
`test/fixtures/` desde la raíz del repositorio. Las salidas están recortadas
(marcadas con `...`); los tamaños de archivo y los recuentos de diagnósticos
corresponden a harness-bridge 0.2.0. En los ejemplos, `harness-bridge` es la
CLI instalada; si ejecutas desde TypeScript, sustituye `harness-bridge` por
`npx tsx src/cli.ts`.

### Claude Code → Cursor

```sh
harness-bridge convert --from claude-code --to cursor \
  --src test/fixtures/claude-code --out ./out-cursor
```

```text
Converting claude-code -> cursor (src: test/fixtures/claude-code, out: ./out-cursor, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target cursor:
  write AGENTS.md (365 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write .cursor/rules/api.mdc (225 bytes)
  write .cursor/rules/nested-security.mdc (149 bytes)
  write .cursor/rules/style.mdc (125 bytes)
  write .cursor/rules/testing.mdc (154 bytes)
  write .cursor/skills/changelog/SKILL.md (428 bytes)
  write .cursor/skills/deploy/SKILL.md (533 bytes)
  write .cursor/skills/deploy/references/runbook.md (81 bytes)
  write .cursor/skills/deploy/scripts/deploy.sh (58 bytes)
  write .cursor/skills/frontend-component/SKILL.md (188 bytes)
  write .cursor/skills/review/SKILL.md (261 bytes)
  write .cursor/agents/code-reviewer.md (239 bytes)
  write .cursor/agents/security-auditor.md (225 bytes)
  write .cursor/mcp.json [merge json] (696 bytes)
  write .cursor/hooks.json [merge json] (476 bytes)
  write .cursor/permissions.json [merge json] (91 bytes)
  wrote AGENTS.md (created)
  ...
Loss report (cursor):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 54, info: 1
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (claude-md, claude-local-md, claude-claude-md) merged into AGENTS.md; Cursor has one AGENTS.md per directory
  rules: 1
    - warn/lossy [nested-security · frontmatter.description]: Field 'frontmatter.description' from claude-code is not representable in cursor; not carried over
  skills: 12
    - warn/lossy [changelog · body]: Cursor has no documented placeholder substitution syntax; {{SHELL:git diff HEAD}} replaced with readable text
    - warn/lossy [deploy · frontmatter.argument-hint]: Field 'frontmatter.argument-hint' from claude-code is not representable in cursor; not carried over
    - warn/lossy [deploy · allowedTools]: Skill allowedTools (bash(git status), bash(npm run build), read) are not supported in Cursor Agents Window skills; not carried over
    ...
  commands: 11
    - warn/approximated [frontend-component]: Command 'frontend-component' converted to a Cursor skill at .cursor/skills/frontend-component/SKILL.md with disable-model-invocation: true (Cursor migrates commands to skills)
    ...
```

Cursor conserva instrucciones, reglas, skills, agentes, MCP, hooks y permisos
parciales. Los comandos pasan a ser skills solo manuales; revisa el informe
para ver las reglas de permisos `ask`/`deny` descartadas, los hooks HTTP
descartados y los avisos sobre scripts de hooks.

### Claude Code → OpenCode (V1 por defecto, V2 opcional)

El dialecto por defecto es V1, el que usa el `opencode-ai@1.19.6` estable
actual:

```sh
harness-bridge convert --from claude-code --to opencode \
  --src test/fixtures/claude-code --out ./out-opencode-v1
```

```text
Converting claude-code -> opencode (src: test/fixtures/claude-code, out: ./out-opencode-v1, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  write AGENTS.md (657 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write src/api/AGENTS.md (231 bytes)
  write src/auth/AGENTS.md (165 bytes)
  write .opencode/skills/changelog/SKILL.md (428 bytes)
  write .opencode/skills/deploy/SKILL.md (591 bytes)
  write .opencode/skills/deploy/references/runbook.md (81 bytes)
  write .opencode/skills/deploy/scripts/deploy.sh (58 bytes)
  write .opencode/commands/frontend-component.md (122 bytes)
  write .opencode/commands/review.md (200 bytes)
  write .opencode/agents/code-reviewer.md (327 bytes)
  write .opencode/agents/security-auditor.md (254 bytes)
  write opencode.json [merge json] (982 bytes)
  ...
Loss report (opencode):
Loss report: 54 diagnostic(s) — errors: 0, warnings: 49, info: 5
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (claude-md, claude-local-md, claude-claude-md) merged into AGENTS.md; OpenCode has one AGENTS.md per directory
  rules: 5
    - warn/lossy [nested-security · frontmatter.description]: Field 'frontmatter.description' from claude-code is not representable in opencode; not carried over
    - warn/approximated [api]: Rule 'api' has no native rule format in opencode; converted to nested instructions at src/api/AGENTS.md (glob scope approximated by directory scoping)
    - warn/approximated [style]: Rule 'style' has no native rule format in opencode; appended to AGENTS.md as an always-loaded section (activation: always)
    ...
```

`opencode.json` en V1 (recortado; los valores secretos nunca aparecen en el
informe, y en un archivo de destino real `headers`/`environment` contienen los
valores reales):

```text
{
  "mcp": {
    "api-server": { "type": "remote", "url": "https://api.example.com/mcp", "timeout": 45000 },
    "local-tools": { "type": "local", "command": ["node", "scripts/mcp-server.js", "--port", "3000"] },
    "memory": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-memory"] }
  },
  "permission": {
    "bash": { "npm run *": "allow", "git push *": "ask", "curl *": "deny" },
    "read": { "src/**": "allow", ".env": "deny", ".env.*": "deny", "secrets/*": "deny" },
    "api-server_*": "allow",
    "edit": { "secrets/*": "deny" }
  }
}
```

Pasa `--opencode-config v2` para emitir el dialecto V2 (`mcp.servers` y un
array `permissions` ordenado) para versiones de OpenCode compatibles con V2:

```sh
harness-bridge convert --from claude-code --to opencode --opencode-config v2 \
  --src test/fixtures/claude-code --out ./out-opencode-v2
```

```text
Converting claude-code -> opencode (src: test/fixtures/claude-code, out: ./out-opencode-v2, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  ...
  write opencode.json [merge json] (1654 bytes)
Loss report (opencode):
Loss report: 55 diagnostic(s) — errors: 0, warnings: 50, info: 5
  instructions: 1
    - warn/lossy [AGENTS.md]: Multiple instructions (...)
  ...
```

```text
{
  "mcp": {
    "servers": {
      "api-server": { "type": "remote", "url": "https://api.example.com/mcp", "timeout": { "execution": 45000 } },
      ...
    }
  },
  "permissions": [
    { "action": "shell", "resource": "npm run *", "effect": "allow" },
    { "action": "read", "resource": "src/**", "effect": "allow" },
    { "action": "api-server_*", "resource": "*", "effect": "allow" },
    ...
    { "action": "shell", "resource": "git push *", "effect": "ask" },
    ...
    { "action": "shell", "resource": "curl *", "effect": "deny" }
  ]
}
```

El informe V1 tiene 54 diagnósticos frente a 55 en V2 porque cada dialecto
informa de compromisos distintos: V1 además indica que `disableModelInvocation`
no tiene equivalente en V1 para la skill `deploy`, mientras que V2 informa de
los dos mapeos de `timeoutMs` a `timeout.execution` en MCP (y usa redacción
específica de V2 para agentes/plugins).

### Claude Code → Codex + Copilot (multitarget)

```sh
harness-bridge convert --from claude-code --to codex,copilot --force \
  --src test/fixtures/claude-code --out ./out-multi
```

```text
Converting claude-code -> codex, copilot (src: test/fixtures/claude-code, out: ./out-multi, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target codex:
  write AGENTS.md (657 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write src/api/AGENTS.md (231 bytes)
  write src/auth/AGENTS.md (165 bytes)
  write .agents/skills/changelog/SKILL.md (428 bytes)
  ...
  write .codex/agents/code-reviewer.toml (268 bytes)
  write .codex/hooks.json [merge json] (467 bytes)
  write .codex/rules/harness-bridge.rules (209 bytes)
  write .codex/config.toml [merge toml] (476 bytes)
  ...
Loss report (codex):
Loss report: 61 diagnostic(s) — errors: 0, warnings: 61, info: 0
  ...
Target copilot:
  write .github/instructions/api.instructions.md (208 bytes)
  write .github/instructions/nested-security.instructions.md (132 bytes)
  write .github/instructions/testing.instructions.md (137 bytes)
  write .github/copilot-instructions.md (492 bytes)
  write packages/api/AGENTS.md (115 bytes)
  write .github/skills/changelog/SKILL.md (428 bytes)
  ...
  write .mcp.json [merge json] (742 bytes)
  write .github/hooks/hooks.json [merge json] (503 bytes)
  ...
Loss report (copilot):
Loss report: 53 diagnostic(s) — errors: 0, warnings: 53, info: 0
  ...
```

Ambos destinos planifican la ruta anidada `packages/api/AGENTS.md`. Sin
`--force`, el primer destino la escribe y el segundo informa de
`CONFLICT packages/api/AGENTS.md: target already exists; use --force to overwrite`;
se aborta toda la escritura de ese destino y el comando sale con `1`. Pasa
`--force` cuando los destinos compartan rutas, o usa directorios `--out`
distintos.

### Cursor → Claude Code

```sh
harness-bridge convert --from cursor --to claude-code \
  --src test/fixtures/cursor --out ./out-claude
```

```text
Converting cursor -> claude-code (src: test/fixtures/cursor, out: ./out-claude, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target claude-code:
  write CLAUDE.md (242 bytes)
  write packages/web/CLAUDE.md (145 bytes)
  write .claude/rules/always.md (241 bytes)
  write .claude/rules/backend-api.md (156 bytes)
  write .claude/rules/migrations.md (212 bytes)
  write .claude/rules/react-components.md (324 bytes)
  write .claude/rules/rpc-conventions.md (248 bytes)
  write .claude/skills/react-patterns/SKILL.md (340 bytes)
  write .claude/skills/react-patterns/references/patterns.md (146 bytes)
  write .claude/skills/release-checklist/SKILL.md (284 bytes)
  write .claude/skills/release-checklist/scripts/verify.sh (70 bytes)
  write .claude/agents/security-auditor.md (567 bytes)
  write .claude/agents/test-writer.md (160 bytes)
  write .mcp.json [merge json] (654 bytes)
  write .claude/settings.json [merge json] (997 bytes)
  ...
Loss report (claude-code):
Loss report: 22 diagnostic(s) — errors: 0, warnings: 19, info: 3
  instructions: 0
  rules: 4
    - warn/lossy [backend-api · description]: Rule description 'Backend API route conventions' is not supported by Claude Code rules; not carried over
    - warn/lossy [migrations · activation]: Rule activation 'manual' approximated as an always-loaded Claude Code rule
    - warn/lossy [rpc-conventions · description]: Rule description 'RPC service conventions and patterns for the backend' is not supported by Claude Code rules; not carried over
    - warn/lossy [rpc-conventions · activation]: Rule activation 'model' approximated as an always-loaded Claude Code rule
  skills: 2
    - warn/lossy [react-patterns · frontmatter.icon]: Field 'frontmatter.icon' from cursor is not representable in claude-code; not carried over
    - warn/lossy [react-patterns · frontmatter.color]: Field 'frontmatter.color' from cursor is not representable in claude-code; not carried over
  ...
```

Los cuatro modos de activación de reglas de Cursor (always, globs, model,
manual) se mapean a reglas de Claude Code; las reglas solo manual/model se
convierten en reglas siempre cargadas con un diagnóstico `lossy`, y las
descripciones no admitidas se informan como `lossy` con `field: 'description'`.

### Gemini CLI → OpenCode

```sh
harness-bridge convert --from gemini-cli --to opencode \
  --src test/fixtures/gemini-cli --out ./out-gemini-opencode
```

```text
Converting gemini-cli -> opencode (src: test/fixtures/gemini-cli, out: ./out-gemini-opencode, scope: project, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  write AGENTS.md (416 bytes)
  write packages/api/AGENTS.md (135 bytes)
  write .opencode/skills/code-reviewer/SKILL.md (642 bytes)
  write .opencode/skills/code-reviewer/scripts/review.js (154 bytes)
  write .opencode/skills/deploy/SKILL.md (286 bytes)
  write .opencode/skills/deploy/references/runbook.md (114 bytes)
  write .opencode/commands/git-commit.md (190 bytes)
  write .opencode/commands/grep-code.md (168 bytes)
  write .opencode/commands/review.md (249 bytes)
  write .opencode/agents/researcher.md (292 bytes)
  write .opencode/agents/security-auditor.md (494 bytes)
  write opencode.json [merge json] (659 bytes)
  wrote AGENTS.md (created)
  ...
Loss report (opencode):
Loss report: 42 diagnostic(s) — errors: 0, warnings: 37, info: 5
  instructions: 0
  rules: 0
  skills: 0
  commands: 2
    - warn/lossy [git-commit · file]: Field 'file' from gemini-cli is not representable in opencode; not carried over
    - warn/lossy [review · body]: OpenCode commands do not expand @path file references ({{FILE:docs/best-practices.md}} replaced with readable text)
  agents: 12
    - warn/lossy [researcher · kind]: Field 'kind' from gemini-cli is not representable in opencode; not carried over
    ...
```

Los comandos TOML y los agentes de Gemini CLI se convierten a OpenCode; los
marcadores `@file` de los comandos pasan a prosa legible con un diagnóstico
`lossy` porque OpenCode no expande las plantillas `@path` almacenadas.

### Inspección y enmascarado de secretos

```sh
harness-bridge inspect --from claude-code --src test/fixtures/claude-code
```

```text
Harness: claude-code
Instructions: 4
  - claude-md
  - claude-local-md
  - claude-claude-md
  - packages-api-claude-md (dir: packages/api)
Rules: 4
  - api [src/api/**/*.ts, src/api/**/*.tsx]
  - nested-security [src/auth/**]
  - style [always]
  - testing [tests/**, e2e/**]
Skills: 2
  - changelog: Summarize uncommitted changes and flag risky edits. Use when asked what changed or for a review.
  - deploy: Deploy the service to a target environment. Use when the user asks to deploy or roll back a release. (2 supporting file(s))
Commands: 2
  - frontend-component: Scaffold a new component
  - review: Review the current diff for bugs
Agents: 2
  - code-reviewer: Reviews code for quality and best practices
  - security-auditor: Audits authentication and authorization code for vulnerabilities
MCP servers: 4
  - api-server [http] (env/headers values masked)
  - local-tools [stdio] (env/headers values masked)
  - memory [stdio] (env/headers values masked)
  - sse-server [sse] (env/headers values masked)
Hooks: 4
  - postToolUse (edit|write) [command]
  - preToolUse (bash) [command]
  - userPromptSubmit [prompt]
  - sessionStart (startup) [http]
Permissions: allow=3 ask=1 deny=5
Diagnostics: 0
```

Con `--json`, los valores se enmascaran del mismo modo:

```sh
harness-bridge inspect --from claude-code --src test/fixtures/claude-code --json
```

```text
{
  ...
  "mcpServers": [
    ...
    {
      "name": "local-tools",
      ...
      "env": {
        "API_KEY": "***",
        "CACHE_DIR": "***"
      },
      ...
    }
  ],
  ...
}
```

### Conversión con ámbito de usuario

`--scope user` lee archivos de usuario de `$HOME` (o de `--src`) pero escribe
solo bajo `--out`. Este ejemplo usa un home falso temporal para no tocar nunca
el tuyo real:

```sh
export DEMO_HOME=/tmp/hb-demo-home
mkdir -p "$DEMO_HOME/.claude"
printf 'Always run the test suite before committing.\n' > "$DEMO_HOME/.claude/CLAUDE.md"
HOME="$DEMO_HOME" harness-bridge convert --from claude-code --to opencode \
  --scope user --out /tmp/hb-user-out
```

```text
Converting claude-code -> opencode (src: /tmp/hb-demo-home, out: /tmp/hb-user-out, scope: user, kinds: instructions,rules,skills,commands,agents,mcp,hooks,permissions)

Target opencode:
  write .config/opencode/AGENTS.md (45 bytes)
  wrote .config/opencode/AGENTS.md (created)

Loss report (opencode):
Loss report: 0 diagnostic(s) — errors: 0, warnings: 0, info: 0
  instructions: 0
  rules: 0
  skills: 0
  commands: 0
  agents: 0
  mcp: 0
  hooks: 0
  permissions: 0
```

El archivo se escribió en `/tmp/hb-user-out/.config/opencode/AGENTS.md`; tu
`~/.config/opencode/` real no se toca.

## Seguridad y secretos

- **Confinamiento al directorio de salida:** cada destino de escritura se
  valida y se confina a `--out`. Se rechazan el path traversal (`..`), las
  rutas absolutas, los prefijos de unidad y los bytes NUL; se rechazan los
  destinos que son enlaces simbólicos y los enlaces simbólicos en ancestros que
  escapan de `--out`. Los ajustes que solo existen a nivel global se escriben
  como fragmentos en `harness-bridge-out/<target>/` dentro de `--out`.
- **Sin sobrescrituras silenciosas:** si existe un archivo que no es de fusión
  → conflicto y salida `1` salvo `--force`. Las configuraciones compartidas se
  fusionan en profundidad clave a clave. Un destino de fusión existente mal
  formado es un conflicto salvo `--force`.
- **Enmascarado de secretos:** los valores de
  `env`/`environment`/`headers`/`http_headers` de MCP y las claves con aspecto
  de secreto (`api-key`, `token`, `secret`, `password`, `authorization`,
  `credential`) se enmascaran como `***` en `inspect`, `--dry-run`,
  `convert --json` y los informes Markdown. El enmascarado cubre
  previsualizaciones JSON/JSONC, TOML, YAML y frontmatter YAML de Markdown; el
  contenido binario planificado se muestra como marcador de bytes/base64 sin
  inspección. `check --diff` enmascara también el archivo del disco, oculta los
  comentarios que podrían contener secretos y no muestra nada de un archivo que
  no puede analizar con seguridad. Los errores de análisis nunca citan el
  archivo. También se enmascaran los argumentos y parámetros de URL con nombre de
  secreto (`--token x`, `?api_key=x`), y los secretos en comandos de hooks, reglas de
  permisos, scripts y prosa cuando su forma los delata; una contraseña sin dígitos en
  texto corriente no se reconoce. Por defecto los valores secretos reales se copian tal
  cual a los archivos de configuración de destino;
  [`--secrets env` o `strip`](#secretos) lo evita. Los diagnósticos nunca los
  imprimen.
- **Binarios independientes seguros:** los binarios de release se compilan con
  los autocargadores del directorio de trabajo de Bun desactivados
  (`--no-compile-autoload-bunfig`, `--no-compile-autoload-dotenv`,
  `--no-compile-autoload-tsconfig`, `--no-compile-autoload-package-json`), de
  modo que ejecutar `harness-bridge` dentro de un repositorio no confiable no
  puede ejecutar un script de precarga de `bunfig.toml` ni inyectar variables
  de `.env`. Esto está cubierto por las pruebas de humo y las pruebas en modo
  binario (auditoría O-01).
- **Sin conexión y sin ejecución:** la CLI no hace peticiones de red (los
  globs/URLs de las instrucciones se conservan, no se descargan), no ejecuta
  scripts de hooks ni artefactos convertidos, y no tiene telemetría.
- **Escrituras atómicas y reversión:** las escrituras se comprueban por destino
  y luego cada archivo se escribe en un temporal del mismo directorio y se
  renombra a su sitio. Si uno falla, se revierten los archivos ya escritos para
  ese destino y una línea `ROLLBACK` indica si la reversión funcionó. Los
  destinos completados antes en el mismo comando se mantienen; los archivos no
  relacionados nunca se modifican.

## Preguntas frecuentes (FAQ)

**¿Por qué se ha descartado mi elemento?**
El harness de destino no tiene equivalente y el diagnóstico explica por qué.
Revisa el elemento en el informe de pérdidas, convierte a un destino que lo
admita o vuelve a crearlo a mano. `--dry-run` muestra el plan antes de escribir
nada. Nada se descarta sin un diagnóstico.

**¿OpenCode V1 o V2?**
El `opencode-ai@1.19.6` estable actual usa el formato de configuración V1, así
que `harness-bridge` emite **V1 por defecto** (`mcp.<name>`, objeto
`permission`, frontmatter de agentes V1). Pasa `--opencode-config v2` para
versiones compatibles con V2 (`mcp.servers`, `permissions[]` ordenado,
frontmatter de agentes V2). La lectura acepta ambos dialectos, y las
construcciones solo V2 que no se pueden expresar en V1 se informan con
diagnósticos `dropped`/`lossy` en lugar de emitir una configuración no válida.

**¿Y las conversiones encadenadas (`A → B → C`)?**
Mejor convierte directamente `A → C`: el harness intermedio `B` solo puede
representar lo que admite su formato, así que los artefactos estructurados se
aplanan, los fallbacks de marcadores se convierten en texto literal y las
aproximaciones se acumulan. Si lo necesitas, `--via B` ejecuta los dos pasos en
un solo comando y marca cada diagnóstico con su paso. Consulta
[docs/CHAINING.md](docs/CHAINING.md) para ver las diferencias documentadas.

**¿Windsurf o Devin?**
Windsurf ahora es Devin Desktop. El adaptador `windsurf` lee las
disposiciones antiguas `.windsurf/` y las actuales `.devin/` más `AGENTS.md`, y
siempre escribe la disposición actual `.devin/`. Los archivos antiguos
`.windsurf/` son entradas de solo lectura; los antiguos workflows de Cascade se
escriben como skills solo manuales.

**¿Cursor o Grok Build?**
La documentación de Cursor ahora se llama Grok Build. `harness-bridge` tiene
dos adaptadores: `cursor` para la disposición de Cursor Agents Window/IDE
(`.cursor/rules/*.mdc`, `.cursor/skills`, `.cursor/agents`, `.cursor/mcp.json`,
`.cursor/hooks.json`, `.cursor/permissions.json`) y `grok` para la interfaz de
terminal de Cursor (`.grok/rules/*.md`, `.grok/skills`, `.grok/agents`,
`.grok/config.toml`, `.grok/hooks`). Convierte entre ellos directamente con
`--from cursor --to grok` o al contrario.

**¿Roo Code sigue siendo compatible?**
Roo Code se archivó el 2026-05-15. El adaptador `roo-code` sigue disponible
como origen y destino, pero cada plan emite un diagnóstico de aviso indicando
el archivo; hooks y permisos no tienen formato y se descartan.

**¿Por qué no se copian por defecto los scripts de los hooks?**
Los comandos de los hooks se conservan como cadenas de comando, pero un script
al que se refieren (por ejemplo `.claude/hooks/lint.sh`) suele necesitar
cambios: los contratos de stdin/stdout y los códigos de salida de los hooks
difieren entre harnesses. Una conversión entre harnesses emite un diagnóstico
`lossy` por cada script referenciado. Usa
[`--copy-hook-scripts`](#scripts-de-hooks) para copiarlos y ajustar las rutas, y
después revísalos. Los destinos sin formato declarativo de hooks (por ejemplo OpenCode)
descartan los hooks con un diagnóstico y nunca generan código de plugin.

**¿Reescribe mis prompts con un LLM?**
No. `harness-bridge` hace conversión determinista de sintaxis y formato. Mapea
marcadores, frontmatter, rutas, nombres de herramientas, eventos y esquemas de
configuración; no reescribe el contenido de tus prompts.

**¿Por qué `convert` ha salido con código 1?**
El código `1` significa un error de ejecución/E/S, un diagnóstico de nivel
error o un conflicto de escritura (por ejemplo, un archivo existente que no es
de fusión sin `--force`, incluidos dos destinos en un mismo comando que
planifican la misma ruta), también si lo encuentra `--dry-run`. Los avisos solos salen con `0`. Usa `--dry-run` o
`--report` para revisar el informe. El uso incorrecto sale con `2`.

**¿Mis secretos se envían a algún sitio?**
No. No hay llamadas de red ni telemetría. Los valores secretos se enmascaran
en toda la salida de terminal, JSON e informes, y se copian tal cual solo en
los archivos de configuración de destino que hayas pedido escribir bajo
`--out`.

**¿Puedo convertir solo algunos tipos de artefacto?**
Sí: `--kinds instructions,skills` (subconjunto separado por comas de los ocho
tipos). Los nombres de tipo desconocidos salen con `2`.

**¿Dónde van los ajustes que solo existen a nivel global?**
Para los destinos con configuración solo global (por ejemplo, los ajustes MCP
de Cline o los `context_servers` de Zed), `harness-bridge` escribe un fragmento
en `harness-bridge-out/<target>/` dentro de `--out` y añade un
diagnóstico/nota, así que nunca toca archivos fuera de `--out`.

## Pruebas y calidad

- **Pruebas unitarias, de ida y vuelta, de matriz y golden.** La suite de
  vitest cubre frontmatter, marcadores, mapas de herramientas/eventos, el
  escritor seguro (confinamiento, `--force`, fusión JSON/JSONC/TOML/YAML,
  escape por enlaces simbólicos), la lectura/planificación de cada adaptador,
  invariantes de registro, rutas adversarias y entrada mal formada,
  idempotencia, enmascarado de secretos en todos los adaptadores y salidas de
  la CLI, e2e de la CLI, pruebas del instalador contra un servidor local falso
  de releases, la matriz completa de conversión 14×14 (cobertura exacta de
  diagnósticos por elemento más comprobaciones a nivel de campo para skills,
  MCP y hooks), reglas de permisos comparadas por lo que deciden ambas
  herramientas, comportamiento simulado de Windows y macOS, y conversiones
  encadenadas. Los manifiestos golden
  (`test/golden/snapshots/*.json`) fijan los hashes de los archivos
  planificados y los diagnósticos de los 196 pares origen×destino por defecto
  más las variantes OpenCode V2 y Copilot legacy prompts (198 manifiestos de
  destino). Ejecución normal en modo Node en v0.2.0: **33 archivos de prueba,
  811 superadas, 2 omitidas (813 pruebas)**; las 2 omitidas son las
  comprobaciones en modo binario (entorno reducido y autocarga de
  bunfig/.env) que se ejecutan cuando `HB_CLI_BIN` apunta a un binario
  compilado.
- **Sandbox con harness reales.** La imagen Docker desechable `hb-sandbox`
  contiene las CLI reales de los harness —Claude Code, OpenCode, Codex CLI,
  Gemini CLI, GitHub Copilot CLI, Cline CLI, Kiro CLI, Grok Build (antes Cursor
  CLI), Aider y Devin CLI— además del binario Linux compilado. Verifica que los
  artefactos convertidos se cargan e interpretan realmente en las herramientas
  reales (introspección sin conexión donde se admite, más pruebas de humo
  en vivo contra el clúster NaN con el modelo **`qwen4-35b-a3b`**, esfuerzo de
  razonamiento `high`). El ejecutor de pruebas monta el repositorio en solo
  lectura, ejecuta cada intento de comprobación en vivo en un contenedor hijo
  aislado nuevo con solo el proyecto convertido de esa comprobación, analiza
  las transcripciones para marcar `pass-via-file-read` cuando un modelo se
  limitó a leer el archivo del artefacto, incluye controles negativos e
  informa de las comprobaciones esperadas como no soportadas que se observan
  como superadas con el estado `unexpected-pass`. Consulta
  [sandbox/README.md](sandbox/README.md) (y [sandbox/TOOLS.md](sandbox/TOOLS.md)
  para el cableado de cada herramienta y los últimos resultados verificados por
  herramienta).

  Última ejecución completa (conversor v0.2.0, 18-12-2026; offline + en vivo +
  ida y vuelta, 3 intentos por comprobación en vivo): **0 fallos, 0 aprobados
  inesperados, 63/63 controles negativos limpios**, 316 comprobaciones
  superadas (76 de ellas para elementos que el conversor declara aproximados),
  58 no soportadas esperadas (elementos que el conversor declara descartados, o
  herramientas sin conexión en vivo con NaN: Gemini CLI, Kiro CLI, Devin CLI),
  5 hallazgos leves (la configuración MCP solo global y los scripts de hooks de
  Cline, que el informe de pérdidas ya declara) y 12 avisos
  `pass-via-file-read` (el modelo además leyó el archivo del artefacto).
- **Auditorías.** [docs/AUDIT.md](docs/AUDIT.md) recoge la primera
  autoauditoría (DeepSeek V4 Flash, 13 hallazgos F-01…F-13);
  [docs/AUDIT-OPUS.md](docs/AUDIT-OPUS.md) recoge la auditoría independiente de
  Opus 5.5 sobre el binario compilado (hallazgos O-01…O-13, incluido el agujero
  de seguridad de autocarga de `bunfig.toml`/`.env` del binario, corregido en
  v0.1.1). La mayoría de los hallazgos restantes se resolvieron en v0.2.0; lo
  que sigue abierto se sigue
  en [docs/ROADMAP.md](docs/ROADMAP.md).

## Desarrollo

El flujo de trabajo mantenido necesita solo **Docker Engine con `buildx`** (y
`git`). Node, npm y Bun se ejecutan dentro de contenedores; GNU `make` es
opcional. `sh scripts/docker.sh <command>` es la única implementación del
pipeline (resuelve la raíz del repositorio a partir de su propia ubicación). No
hay `docker-compose.yml`; los objetivos de Makefile delegan en
`scripts/docker.sh`.

| Comando | Equivalente en Make | Qué hace |
|---|---|---|
| `sh scripts/docker.sh test` | `make test` | Typecheck + suite completa de vitest en un contenedor `node:24-bookworm-slim` |
| `sh scripts/docker.sh typecheck` | `make typecheck` | Solo `tsc --noEmit` |
| `sh scripts/docker.sh bins` | `make bins` | Compila en cruz los 6 binarios independientes + archivos de release en `dist/bin/` y verifica `SHA256SUMS` |
| `sh scripts/docker.sh test-binary` | `make test-binary` | Suite completa de vitest contra el binario Linux compilado (`HB_CLI_BIN`) |
| `sh scripts/docker.sh smoke` | `make smoke` | Prueba de humo del binario Linux en un contenedor `debian:bookworm-slim` sin Node ni Bun |
| `sh scripts/docker.sh ci` | `make ci` | `test` + `bins` + `test-binary` + `smoke` (todos los destinos se compilan una vez y se reutiliza el artefacto) |
| `sh scripts/docker.sh lock` | `make lock` | Regenera `bun.lock` en el contenedor de Bun |
| `sh scripts/docker.sh pins` | `make pins` | Imprime los digests actuales de las imágenes base y los compara con los fijados en el Dockerfile |
| `sh scripts/docker.sh clean` | `make clean` | Elimina `dist/bin/` |

`sh scripts/docker.sh ci` es la puerta local completa: typecheck y vitest en
Node 24, binarios compilados en cruz (ELF, Mach-O y PE32+) con archivos y
`SHA256SUMS`, la suite completa de pruebas conduciendo el binario Linux y una
prueba de humo en una imagen Debian sin Node ni Bun. Las imágenes base están
fijadas por digest en los `ARG` de `docker/Dockerfile`. Consulta
[docs/BUILDING.md](docs/BUILDING.md) para los detalles del pipeline, el
formato de los archivos, la fijación de digests, cómo añadir destinos y la
lista de comprobación de publicación.

Node local (opcional, Node 24 + npm):

```sh
npm ci
npm run typecheck
npm test
npm run build          # tsc -> dist/
npm run docs:notes     # update the generated tables in both READMEs
npm run start -- list  # or: npx tsx src/cli.ts list
```

Ejecutar o actualizar los manifiestos golden:

```sh
npx vitest run test/golden
UPDATE_GOLDEN=1 npx vitest run test/golden   # intentional plan changes only; justify in the commit message
```

Estructura del proyecto (rutas principales):

```text
src/                        CLI, public API, IR, placeholders, tools/events, utils, 14 adapters
test/fixtures/<slug>/       realistic sample trees (one per harness)
test/unit/                  adapter, util, CLI, security, installer and regression tests
test/matrix.test.ts         14×14 conversion matrix + field-level assertions
test/roundtrip.test.ts      A -> IR -> A for every adapter
test/golden/                golden manifests for plan output (198 target manifests)
scripts/                    docker.sh, install.sh, build-binaries.sh, smoke/parity scripts
docker/Dockerfile           multi-stage build (Node tests, Bun binaries, smoke)
.github/workflows/          ci.yml (reusable) and release.yml (gated release)
docs/                       ARCHITECTURE.md, ADAPTER_GUIDE.md, BUILDING.md, CHAINING.md,
                            AUDIT.md, AUDIT-OPUS.md, ROADMAP.md, research-final/
sandbox/                    real-harness verification sandbox (see sandbox/README.md)
```

## Contribuir

Lee [docs/ADAPTER_GUIDE.md](docs/ADAPTER_GUIDE.md) y
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) antes de cambiar adaptadores. En
resumen:

1. Los detalles de formato son autoritativos en
   [docs/research-final/](docs/research-final): no inventes campos; deja los
   campos desconocidos en `extra` o descártalos con un diagnóstico.
2. Cada adaptador vive en `src/adapters/<slug>.ts`, tiene un fixture en
   `test/fixtures/<slug>/` y lo recogen automáticamente el registro y las
   pruebas de ida y vuelta, matriz y golden en cuanto se registra.
3. Cada elemento o campo perdido o descartado debe generar un diagnóstico que
   nombre el elemento; `plan()` sigue siendo puro (sin E/S).
4. Ejecuta `npx vitest run` / `sh scripts/docker.sh ci`. Las instantáneas
   golden deben permanecer idénticas byte a byte en los refactors;
   regenéralas intencionadamente con
   `UPDATE_GOLDEN=1 npx vitest run test/golden` y explica el motivo en el
   commit.
5. Mantén la documentación (`README.md`, `README.es.md`, `CHANGELOG.md`,
   `docs/ROADMAP.md`) sincronizada con el comportamiento.

## Hoja de ruta

Consulta [docs/ROADMAP.md](docs/ROADMAP.md). v0.2.0 ha incluido OpenCode V1
por defecto con la opción V2, soporte de marcadores por tipo de artefacto,
`paths` en skills, pruebas de matriz/golden más estrictas, CI que compila una
sola vez con releases condicionadas, archivos de release con imágenes base
fijadas por digest, el punto de entrada único `scripts/docker.sh` y el sandbox
con harness reales. Quedan pendientes nuevos tipos de artefacto como
plugins/workflows (X-1/X-2), la publicación en npm, la firma de
código/notarización y que la suite de pruebas pase en Windows y macOS (S-4).

## Licencia

MIT — consulta [LICENSE](LICENSE). Copyright (c) 2026 Ruben Lago Lopez.
