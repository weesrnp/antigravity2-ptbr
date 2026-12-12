<p align="center">
  <img src="assets/banner.jpg" alt="Antigravity 2.0 em português do Brasil" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Antigravity-v2.40.0%2B-blue?style=flat-square" alt="Antigravity v2.40.0+" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.22.2-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/JavaScript-ES2022-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="JavaScript" />
  <img src="https://img.shields.io/badge/Electron-ASAR%20Patcher-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/Idioma-pt--BR-009C3B?style=flat-square" alt="pt-BR" />
  <img src="https://img.shields.io/badge/Licen%C3%A7a-MIT-1A73E8?style=flat-square" alt="Licença MIT" />
</p>

# Antigravity 2.0 em português do Brasil

Tradução da interface do Antigravity 2.0 (editor de código com agentes de IA, do Google) para português do Brasil. Um script em Node.js, sem dependências externas, aplica a tradução diretamente no `resources/app.asar` do aplicativo. Antes de alterar qualquer coisa, ele salva uma cópia do arquivo original (`app.asar.bak`) para que você possa restaurar o inglês quando quiser.

> **Projeto comunitário e não oficial.** Sem vínculo com o Google.

Compatível com o Antigravity 2.40.0+ (testado no Windows).

## Novidades da versão 2.40.0

- Interface atualizada para o Antigravity 2.40.0, chegando a 5.990 entradas traduzidas nos seis dicionários e mantendo a cobertura das 124 descrições de plugins e servidores MCP do catálogo local.
- Tradução dos novos controles de áudio das abas do navegador integrado (`Silenciar aba` / `Ativar som da aba`), do botão `Rolar até o topo`, dos estados da sessão ao vivo e do recolhimento da lista de plugins na barra lateral (`Recolher plugins` / `Expandir plugins`).
- Cobertura para convites de projeto e agentes de equipe compartilhados (`Aceitar convite para...`, `Recusar convite para...`, `Convidado por @`, selo `Administrador`), espaço de trabalho ABFS (Beta), perguntas paralelas e opções para retroceder a conversa (`Retroceder` / `Retroceder para antes de`).
- Tradução dos avisos de políticas corporativas da organização, mensagens detalhadas de microfone e ditado por voz, sincronização de plugins entre computador e sessões remotas e novos avisos de cota atingida por modelo.
- Regras dinâmicas e contextuais ampliadas para o novo seletor de modelos, botões de convite, áudio por aba e retrocesso da conversa, mantendo o isolamento de código, terminal e mensagens.

Se você já usava uma versão anterior da tradução, baixe a release mais recente (ou rode `git pull`), feche o Antigravity por completo e execute o instalador outra vez. O backup original (`app.asar.bak`) continua preservado.

## Instalar

Requisito: [Node.js](https://nodejs.org) (versão LTS).

1. Baixe a versão mais recente na página de [Releases](https://github.com/weesrnp/antigravity2-ptbr/releases/latest) (ou em **Code** → **Download ZIP**) e extraia a pasta, ou clone com `git clone`.
2. Feche o Antigravity por completo.
3. Rode o instalador do seu sistema:

| Sistema | Instalar | Desinstalar |
| :--- | :--- | :--- |
| Windows | duplo clique em `Instalar-pt-BR.bat` | duplo clique em `Desinstalar-pt-BR.bat` |
| macOS (não testado nesta versão) | duplo clique em `Instalar-pt-BR.command` | duplo clique em `Desinstalar-pt-BR.command` |
| Linux (não testado nesta versão) | `./install_linux.sh` | `./uninstall_linux.sh` |

4. Durante a instalação, escolha se quer manter o nome `Antigravity` no canto superior esquerdo (padrão) ou ocultá-lo.
5. Abra o Antigravity novamente.

No macOS, se o sistema bloquear a execução, rode `chmod +x *.command` no Terminal ou libere em **Ajustes do Sistema → Privacidade e Segurança → Abrir mesmo assim**.

## Depois de uma atualização automática (Windows)

Ao instalar a tradução no Windows, um gancho é gravado em `dist/updater.js` dentro do `app.asar`. Quando o Antigravity aplica uma atualização pelo próprio aplicativo, esse gancho inicia uma tarefa única em segundo plano (`scripts/ensure_localized.js --after-update`) que aguarda o instalador terminar, reaplica a tradução com a sua preferência de marca anterior e reabre o programa. O mecanismo não deixa processo residente nem cria entrada de inicialização no sistema, e o gancho sai junto com o backup se você desinstalar a tradução.

Se você atualizar rodando um instalador `.exe` baixado manualmente, o gancho não entra em ação. Nesse caso, abra o programa pelo `Iniciar-Antigravity.bat` (que verifica o `app.asar` antes de abrir e corrige quando necessário) ou feche o Antigravity e rode `Instalar-pt-BR.bat` outra vez.

## Dúvidas frequentes

**Falta o Node.js.** Instale a versão LTS em [nodejs.org](https://nodejs.org) e execute o instalador novamente.

**Erro de permissão.** No Windows, clique com o botão direito em `Instalar-pt-BR.bat` e escolha **Executar como administrador**. No macOS 13 ou superior, o aplicativo em `/Applications` tem proteção do sistema: em **Ajustes do Sistema → Privacidade e Segurança → Gerenciamento de Apps**, autorize o seu Terminal, feche-o por completo e rode o instalador de novo. Se o erro continuar, libere também **Acesso Total ao Disco**.

**A tradução sobrevive às atualizações automáticas no Windows?** Sim, quando a atualização ocorre pelo próprio aplicativo. O gancho gravado em `dist/updater.js` chama `scripts/ensure_localized.js --after-update` apenas durante o processo de atualização e registra o resultado em `%APPDATA%\Antigravity\after-update.log`. Para atualizações feitas com um instalador `.exe` baixado por fora, use `Iniciar-Antigravity.bat` ou rode `Instalar-pt-BR.bat` outra vez.

**A interface voltou para o inglês.** Uma atualização feita fora do fluxo interno do Antigravity (como um `.exe` executado manualmente) sobrescreveu o `app.asar`. Use o `Iniciar-Antigravity.bat` ou rode o instalador outra vez.

**Como voltar ao inglês.** Execute o desinstalador do seu sistema para restaurar o `app.asar` original.

## Corrigir ou sugerir uma tradução

Os textos ficam em `dicts/*.json`, no formato `"texto em inglês": "tradução"`. A chave em inglês não muda; edite só o valor.

| Arquivo | Conteúdo |
| :--- | :--- |
| `common.json` | termos comuns, barra lateral, login, botões |
| `menu_nav.json` | menus do sistema |
| `page_main.json` | conversa, editor, espaço de trabalho |
| `page_agents.json` | agentes, subagentes, Swarm |
| `page_settings.json` | painel de configurações e permissões |
| `page_mcp_knowledge.json` | plugins, catálogo de MCP e base de conhecimento |

Depois de editar:

1. Rode `node scripts/compare_dicts.js` para validar os dicionários.
2. Feche o Antigravity e rode o instalador de novo.

Para sugerir uma correção, abra uma issue ou um pull request com o texto em inglês, a tradução atual e a sugerida. As regras de tradução e o glossário ficam no [AGENTS.md](AGENTS.md#regras-de-tradução).

## Desenvolvimento

Precisa do Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`.

```sh
npm ci
npm test
node scripts/compare_dicts.js
```

Para achar textos novos depois de uma atualização do Antigravity (com o aplicativo aberto para `scan-ui`):

```sh
node scripts/dev_tool.js scan-ui           # textos da interface ainda sem tradução
node scripts/dev_tool.js scan-marketplace  # cache local de plugins e servidores MCP
```

Depois de editar os dicionários e rodar `node scripts/compare_dicts.js`, atualize as bases:

```sh
node scripts/dev_tool.js scan-ui --update-baseline
node scripts/dev_tool.js scan-marketplace --update-baseline
```

Estrutura:

- `localization_engine.js`: detecta a instalação, monta o dicionário, aplica e restaura.
- `src/preload_runtime.js`: tradução do DOM em tempo de execução, com isolamento do conteúdo de código, terminal e conversa.
- `src/main_patches.js`: menus, bandeja, atualização e diálogos nativos.
- `src/asar_patcher.js`: leitura e gravação do ASAR com verificação de integridade.
- `dicts/`: dicionários.
- `scripts/`: `compare_dicts.js`, `dev_tool.js`, `ensure_localized.js`.
- `tests/`: testes com `node --test` e `jsdom`.

## Créditos

- [qqxpee/antigravity2-cn](https://github.com/qqxpee/antigravity2-cn): projeto original, em chinês, do qual este é derivado (MIT).
- [yiheng8023/antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese): dicionários que o projeto original cita como base de parte dos termos (MIT).

## Licença

[MIT](LICENSE). Copyright 2026 qqxpee.
