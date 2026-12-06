---
name: atualizar-traducao-release
description: Detecta novas versões do Antigravity ou novidades no marketplace local, traduz dicionários e regras dinâmicas, valida a suíte de testes e publica nova release pt-BR no GitHub.
---

# Atualizar Tradução pt-BR e Publicar Release

Fluxo completo e autônomo para manter o projeto `antigravity2-ptbr` sincronizado quando o Antigravity atualizar localmente ou receber novos plugins/servidores MCP.

## Contrato de Ativação

### Quando Usar
- Quando a automação diária ou o usuário pedir para verificar e atualizar a tradução pt-BR após uma nova versão do Antigravity ou novos itens no marketplace local.
- Quando `node scripts/check_for_updates.js --json` retornar código `10` (`update_available`).

### Quando NÃO Usar
- Para instalar a tradução no aplicativo em execução (`Instalar-pt-BR.bat`, `localization_engine.js` ou `ensure_localized.js --fix`).
- Para traduzir arquivos isolados fora do ciclo de atualização e release do repositório.

## Fluxo Obrigatório (Etapas 1 a 8)

### Etapa 1 — Detectar atualização (custo mínimo)
1. Execute na raiz do repositório:
   ```powershell
   node scripts/check_for_updates.js --json
   ```
2. Interprete o código de saída:
   - **`0` (`up_to_date`):** responda em uma única linha confirmando que a versão e o marketplace já estão em dia e encerre imediatamente sem editar nada.
   - **`1` (`error`):** relate o erro (por exemplo, Antigravity fechado / `language_server.exe` indisponível) e pare.
   - **`10` (`update_available`):** prossiga para a Etapa 2 usando `currentVersion`, `recommendedTag` e `reasons` retornados no JSON.

### Etapa 2 — Consultar changelog oficial
1. Leia `https://antigravity.google/docs/changelog/` para identificar os recursos, telas e correções da versão `currentVersion`.

### Etapa 3 — Mapear contexto real das novas strings
1. Leia `AGENTS.md`, `scratch/untranslated_ui_diff.json` (se existir) e `scratch/marketplace_catalog_diff.json` (se existir).
2. Para templates `{0}`/`{1}`, fragmentos parciais de JSX e palavras curtas ambíguas, inspecione o contexto no `main.js` em execução com:
   - `node scripts/dev_tool.js search "<termo>"`
   - `node scripts/dev_tool.js slice <pos> [len]`
3. Classifique cada pendência antes de editar:
   - Strings estáticas seguras -> `dicts/*.json` (`common.json`, `page_main.json`, `page_agents.json`, `page_settings.json`, `page_mcp_knowledge.json`, `menu_nav.json`), evitando duplicatas entre arquivos.
   - Templates `{0}`/`{1}`, fragmentos JSX compostos e palavras curtas dependentes de contexto (`Always`, `Trust`, `Untrust`, `Site`, `Action`, `Queued`, `Hidden`, `Location`, `Verified`, etc.) -> regras dinâmicas em `src/preload_runtime.js`.
   - Prompts internos ocultos enviados ao modelo (como `CortexStepSource.SYSTEM`, `renderInfo: { hidden: true }`) -> **ignorar**, não traduzir.
4. Audite o `resources/app.asar` (ou `app.asar.bak`) instalado apenas em modo de leitura para confirmar se as âncoras de `src/main_patches.js` (`MAIN_PROCESS_TEXT_TABLES`, `dist/menu.js`, `dist/tray.js`, `dist/updater.js`, `dist/utils.js`) continuam com correspondência íntegra ou ganharam novos menus nativos.

### Etapa 4 — Traduzir, atualizar runtime e criar testes
1. Siga estritamente as regras de `AGENTS.md`:
   - Português do Brasil natural, acentuação completa, UTF-8 sem BOM, fim de linha LF em `.json`/`.js`/`.cjs`.
   - Chaves em inglês intactas; só valores traduzidos.
   - Botões/comandos no infinitivo, tratamento por "você", formas curtas em abas e botões, respeitando o glossário (`Agent -> Agente`, `Workspace -> Espaço de trabalho`, `Settings -> Configurações`, `File/Folder -> Arquivo/Pasta`, `Skill -> Habilidade`, `Plugin -> Plugin`; sem traduzir `Prompt`, `token`, `commit`, `branch`, `MCP`, `Swarm`, `Sidecar`, `OAuth`, `API`, `Chrome`, `Gemini`).
   - Nunca adicionar palavra solta genérica ou fragmento quebrado nos dicionários globais.
2. Atualize `src/preload_runtime.js` (e `src/main_patches.js` se necessário) preservando intactos todos os seletores de isolamento (editor de código, terminal, mensagens do usuário e respostas do modelo).
3. Adicione testes de regressão em `tests/` cobrindo as novas regras dinâmicas e garantindo que texto de código/terminal/conversa continua protegido.

### Etapa 5 — Portão de qualidade obrigatório
Só avance para a Etapa 6 se **todas** as verificações passarem com 0 erros e 0 avisos:
1. `node scripts/compare_dicts.js` (0 erros, 0 duplicatas, 0 CJK, 0 avisos).
2. `npm test` (0 falhas; no Windows os testes específicos do macOS ficam pulados).
3. `node --check` em `localization_engine.js`, em cada arquivo de `src/` e em cada arquivo de `scripts/`.
4. `node scripts/dev_tool.js scan-marketplace` e `node scripts/dev_tool.js scan-ui` para confirmar que só restaram strings cobertas pelo runtime dinâmico ou prompts internos ignorados de propósito.

### Etapa 6 — Atualizar baselines e documentação
1. Atualize as bases:
   ```powershell
   node scripts/dev_tool.js scan-ui --update-baseline
   node scripts/dev_tool.js scan-marketplace --update-baseline
   ```
2. Atualize `README.md`:
   - Badge `Antigravity-v<versão>%2B` e linha de compatibilidade.
   - Nova seção `## Novidades da versão <versão>` em português natural e direto (mesmo tom das versões anteriores, **sem mencionar o repositório chinês**).
3. Atualize `## Estado atual` em `AGENTS.md` com data, versão, total exato de entradas nos dicionários, total de itens do catálogo local e resultado exato de `npm test`.
4. Revalide `npm test`, `node scripts/compare_dicts.js`, `node scripts/dev_tool.js scan-ui` e `node scripts/dev_tool.js scan-marketplace`.

### Etapa 7 — Commits, push e release no GitHub
1. Confira `git status` (garanta que `scratch/` continua ignorado e nada temporário entrou).
2. Faça commits lógicos e limpos em português na branch `main`.
3. Envie para `origin`: `git push origin main`.
4. Grave as notas da release em arquivo temporário UTF-8 sem BOM dentro de `scratch/` (mesmo tom e estrutura da release anterior, **zero menção ao repositório chinês**) e publique:
   ```powershell
   gh release create <recommendedTag> --title "<recommendedTag> - Tradução pt-BR para Antigravity <currentVersion>+" --notes-file scratch/release_notes.md
   git fetch --tags
   ```

### Etapa 8 — Trava de segurança local
- **PROIBIDO** rodar `localization_engine.js`, `Instalar-pt-BR.bat` ou `ensure_localized.js --fix` durante esta rotina, pois eles encerram o Antigravity aberto.
- No resumo final, informe os commits, o link da release publicada e lembre que a tradução nova entra no aplicativo local na próxima vez que ele for fechado e reaberto (ou via `Iniciar-Antigravity.bat` / `Instalar-pt-BR.bat`).
