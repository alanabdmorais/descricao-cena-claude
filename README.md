# DescricaoCena — Gerador de Descrições de Cenas

Gera descrições detalhadas de cenas para vídeos do Pixabay usando IA (Gemini ou Claude), extraindo 3 frames por vídeo com `ffmpeg` e enviando para análise.

---

## Estrutura de Pastas

```
descricao-cena/
├── processar.mjs               ← script principal
├── README.md
├── entrada/
│   └── videos_para_processar.csv   ← coloque seu CSV aqui
├── saida/
│   └── descricoes_geradas.csv      ← gerado automaticamente
└── frames/                         ← frames temporários (apagados após uso)
    └── ID_281170/
        ├── frame_inicio.jpg
        ├── frame_meio.jpg
        └── frame_fim.jpg
```

---

## Pré-requisitos

### 1. Node.js (v18 ou superior)
```bash
node --version   # deve mostrar v18+
```

### 2. ffmpeg
```bash
# Ubuntu / Debian / Termux
sudo apt install ffmpeg

# macOS
brew install ffmpeg

# Verificar instalação
ffmpeg -version
```

### 3. Chave de API

Escolha **um** dos provedores:

| Provedor | Custo | Link |
|----------|-------|------|
| **Gemini** (recomendado) | Gratuito até 60 req/min | [aistudio.google.com](https://aistudio.google.com/app/apikey) |
| **Claude** | Pago (mais preciso) | [console.anthropic.com](https://console.anthropic.com/) |

---

## Como Usar

### Passo 1 — Preparar o CSV de entrada

Crie o arquivo `entrada/videos_para_processar.csv` com as linhas que têm `?` na coluna `BuscarDescricao` da planilha matriz:

```csv
ID,url
281170,https://cdn.pixabay.com/vimeo/281170/flower-3.mp4?width=1280...
110736,https://cdn.pixabay.com/vimeo/110736/ocean-2.mp4?width=1280...
```

> **Dica:** No Google Sheets / Excel, filtre a coluna `BuscarDescricao = ?`, selecione as linhas e exporte apenas as colunas `ID` e `url`.

### Passo 2 — Configurar a chave de API

**Opção A — Variável de ambiente (recomendado):**
```bash
# Gemini
export GEMINI_API_KEY="sua_chave_aqui"

# Claude
export CLAUDE_API_KEY="sua_chave_aqui"
export PROVIDER=claude
```

**Opção B — Editar o script:**

Abra `processar.mjs` e edite as linhas:
```js
GEMINI_API_KEY: process.env.GEMINI_API_KEY || 'SUA_CHAVE_AQUI',
CLAUDE_API_KEY: process.env.CLAUDE_API_KEY || 'SUA_CHAVE_AQUI',
PROVIDER: process.env.PROVIDER || 'gemini',   // 'gemini' ou 'claude'
```

### Passo 3 — Executar

```bash
cd descricao-cena

# Com Gemini (padrão)
node processar.mjs

# Com Claude
PROVIDER=claude node processar.mjs

# Com chave inline
GEMINI_API_KEY=minha_chave node processar.mjs
```

### Passo 4 — Verificar a saída

O arquivo `saida/descricoes_geradas.csv` será gerado:

```csv
ID,Descricao_Cena_PT,Descricao_Cena_EN
281170,"Drone sobrevoando uma cachoeira na floresta tropical...","Drone flying over a waterfall in the tropical rainforest..."
110736,"Vista aérea do mar do Caribe com ondas quebrando...","Aerial view of the Caribbean sea with waves crashing..."
```

### Passo 5 — Atualizar a planilha matriz com PROCV

No Google Sheets / Excel, com o CSV gerado aberto:

```excel
// Coluna Descricao_Cena_PT
=PROCV(A2; [descricoes_geradas.csv]A:C; 2; 0)

// Coluna Descricao_Cena_EN
=PROCV(A2; [descricoes_geradas.csv]A:C; 3; 0)
```

Depois de puxar: **copiar → colar como valor** para remover as fórmulas.

---

## Opções de Configuração

Edite o objeto `CONFIG` no início de `processar.mjs`:

| Opção | Padrão | Descrição |
|-------|--------|-----------|
| `PROVIDER` | `'gemini'` | Provedor de IA: `'gemini'` ou `'claude'` |
| `FRAME_TIMES` | `[0.5, 2.5, 4.5]` | Tempos (segundos) para extração dos frames |
| `FRAME_QUALITY` | `2` | Qualidade do frame (1=melhor, 31=pior) |
| `DELAY_MS` | `1500` | Pausa entre requisições (ms) |
| `KEEP_FRAMES` | `false` | Manter frames após processamento |

---

## Retomada Automática

Se o script for interrompido, **retoma de onde parou** automaticamente. Vídeos já processados com sucesso são pulados.

Basta executar novamente:
```bash
node processar.mjs
```

---

## Solução de Problemas

### "ffmpeg não encontrado"
```bash
sudo apt install ffmpeg   # Linux/Termux
brew install ffmpeg        # macOS
```

### "GEMINI_API_KEY não configurada"
```bash
export GEMINI_API_KEY="sua_chave"
```

### "Nenhum frame extraído"
- Verifique se a URL do vídeo está acessível
- Teste manualmente: `ffmpeg -ss 0.5 -i "URL_DO_VIDEO" -vframes 1 teste.jpg`
- Alguns vídeos do Pixabay exigem a URL direta (não a do player)

### "HTTP 429 — Too Many Requests"
- Aumente o `DELAY_MS` para `3000` ou mais
- O Gemini gratuito tem limite de 60 req/min

### Frames gerados mas descrição vazia
- Verifique se a chave de API está correta
- O modelo pode ter recusado por conteúdo — verifique o vídeo manualmente

---

## Exemplos de Saída

```csv
ID,Descricao_Cena_PT,Descricao_Cena_EN
281170,"Cena de drone sobrevoando uma densa floresta tropical com uma cachoeira imponente ao centro. A vegetação é exuberante com tons de verde vivo. A luz solar filtra pelas copas das árvores criando um ambiente de paz e conexão com a natureza.","Drone shot flying over a dense tropical forest with a majestic waterfall at the center. The vegetation is lush with vivid green tones. Sunlight filters through the tree canopy creating an atmosphere of peace and connection with nature."
```

---

## Integração com o Match Oração

Este projeto gera as colunas `Descricao_Cena_PT` e `Descricao_Cena_EN` que alimentam o sistema **Match Oração Claude** para melhorar a qualidade do match semântico.

Fluxo completo:
```
Planilha Matriz
    ↓ (exportar ID + url com BuscarDescricao = ?)
DescricaoCena → saida/descricoes_geradas.csv
    ↓ (PROCV na planilha)
Planilha Matriz (atualizada com Descricao_Cena_PT + EN)
    ↓ (exportar CSV completo)
Match Oração Claude (match semântico melhorado)
```
