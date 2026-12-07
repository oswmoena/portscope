# PortScope

Panel de escritorio (Tauri 2 + Rust) para ver **qué app está usando cada puerto** en tu máquina, inspirado en el Control Panel de XAMPP.

- Lista los procesos escuchando en TCP con su **nombre de proyecto real** (lee `package.json`, `Cargo.toml`, `pyproject.toml`…), no solo `node` o `python`.
- Detecta el framework (Next.js, Vite, Django, Postgres…) y los **contenedores Docker** con puertos publicados.
- Botón **Puerto libre**: sugiere el siguiente puerto disponible y lo copia al portapapeles.
- Acciones por fila: abrir en el navegador, abrir carpeta, abrir en VS Code, detener (`SIGTERM` / `docker stop`).
- Log de actividad: qué app abrió o liberó qué puerto, en tiempo real.
- **Nombres y grupos propios:** desde el menú `⋯` de cada fila renombras una app (por ejemplo, `nestjjs-clean-architecture-example` → *BXB bff*) o la mueves a un grupo. Los grupos se pliegan, tienen *Detener grupo* y aparecen como submenús en la barra. Todo se recuerda por carpeta de proyecto, aunque la app se reinicie o cambie de puerto.
- **Mapa:** la vista *Mapa* muestra tus apps como cajas que ordenas como en una pizarra, con los grupos como marcos. Conectas una app con otra arrastrando desde su borde derecho, y PortScope **detecta solo** las conexiones que ve entre tus apps (por ejemplo, el BFF llamando a un microservicio o a un Cloud SQL Proxy) y te las sugiere con línea punteada para que las confirmes o descartes. Las apps detenidas quedan en gris en su lugar.
- **Notas y ToDos en el mapa:** con *+ Nota*, doble clic en un espacio vacío o clic derecho → *Nueva nota aquí*. Las líneas que empiezan con `[ ]` son tareas que marcas sin entrar a editar, y la nota muestra el avance (✓ 2/5). Puedes unir una nota a una app (por ejemplo, "Prod: solo lectura" pegada a su proxy). Notas y cajas de apps admiten 7 colores.
- **Figuras con texto y exportar:** *+ Figura* agrega rectángulos, rectángulos redondeados, elipses, rombos, flechas (→ ← ↑ ↓) o texto suelto, con texto adentro (arriba, al medio o abajo; a la izquierda, al centro o a la derecha; en 3 tamaños) y los mismos 7 colores. Las figuras quedan detrás de las apps, así un rectángulo grande sirve para marcar una zona. *Exportar* guarda el mapa completo como PNG, JPEG o PDF. Lo seleccionado (notas, figuras, conexiones) se borra con Backspace o Supr, y todo cambio en el mapa se deshace con ⌘Z / Ctrl+Z (rehacer: ⌘⇧Z / Ctrl+Y).
- **Barra de menú (macOS) / bandeja (Windows):** ve tus apps y sus puertos sin abrir la ventana; cerrar la ventana deja PortScope corriendo ahí.

## Descargar

Instaladores para **macOS** (universal) y **Windows** en [Releases](../../releases/latest).

Los instaladores no están firmados con un certificado de desarrollador:
- **macOS:** la primera vez, clic derecho en la app → *Abrir* (o *Ajustes del Sistema → Privacidad y seguridad → Abrir igualmente*).
- **Windows:** si aparece SmartScreen, *Más información → Ejecutar de todas formas*.

## Actualizaciones

Desde la v0.3.0, PortScope revisa si hay una versión nueva al abrirse y cada 6 horas. Cuando la hay, aparece **Actualizar a vX** en la ventana y en el menú de la barra: un clic la descarga, la instala y reinicia la app. Si tienes la v0.1.0 o la v0.2.0, instala la v0.3.0 a mano una vez.

## Desarrollo

Requisitos: Node 18+, Rust (rustup), Xcode Command Line Tools.

```bash
npm install
npm run tauri dev      # app en modo desarrollo
npm run tauri build    # genera .app / .dmg en src-tauri/target/release/bundle (ver nota abajo)
cd src-tauri && cargo test   # tests de los parsers
```

`tauri build` firma los paquetes de actualización y necesita la clave privada del updater:

```bash
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/portscope.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="…"
```

Sin la clave, compila sin esos paquetes: `npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'`.

## Cómo funciona

| Dato | macOS / Linux | Windows |
|---|---|---|
| PID y puertos | `lsof -iTCP -sTCP:LISTEN` | `netstat -ano` |
| Carpeta del proceso | `lsof -d cwd` | crate `sysinfo` |
| Comando completo | `ps -o command=` | crate `sysinfo` |
| Contenedores | `docker ps` | `docker ps` |
| Conexiones entre apps (mapa) | `lsof -iTCP -sTCP:ESTABLISHED` | `netstat -ano` |

El backend vive en `src-tauri/src/ports.rs` (escaneo y detección), `actions.rs` (acciones), `labels.rs` (nombres y grupos) y `map.rs` (mapa). Nombres, grupos y mapa se guardan en `labels.json` y `map.json`, en la carpeta de configuración de la app. La vista de mapa (`src/map/`) usa React Flow y se carga solo al abrirla.

## Publicar una versión

```bash
git tag v0.1.1 && git push origin v0.1.1
```

Antes, sube la versión en `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`. GitHub Actions compila los instaladores de macOS y Windows, los firma para el updater y los publica en Releases junto con `latest.json`.

La clave del updater vive en los secrets `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, y su clave pública en `plugins.updater.pubkey` de `tauri.conf.json`. **Respáldala:** si se pierde, las copias instaladas ya no pueden actualizarse solas.
