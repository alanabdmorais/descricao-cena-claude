#!/usr/bin/env node
// ============================================================
// descricao-cena — Gerador de Descrições de Cenas via IA
// ============================================================
// Fluxo:
//   1. Lê entrada/videos_para_processar.csv (colunas: ID, url)
//   2. Para cada vídeo extrai 3 frames com ffmpeg
//   3. Envia frames para Gemini ou Claude descrever a cena
//   4. Salva saida/descricoes_geradas.csv
// ============================================================

import fs   from 'fs';
import path from 'path';
import { execSync, spawnSync } from 'child_process';
import https from 'https';
import http  from 'http';

// ── Configuração ─────────────────────────────────────────────
const CONFIG = {
  // Qual provedor usar: 'gemini' ou 'claude'
  PROVIDER: process.env.PROVIDER || 'gemini',

  // Chaves de API (via variável de ambiente ou edite aqui)
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  CLAUDE_API_KEY: process.env.CLAUDE_API_KEY || '',

  // Tempos de extração de frames (segundos)
  FRAME_TIMES: [0.5, 2.5, 4.5],

  // Qualidade do frame (1=melhor, 31=pior)
  FRAME_QUALITY: 2,

  // Pausa entre requisições à IA (ms) — evitar rate limit
  DELAY_MS: 1500,

  // Pastas
  INPUT_CSV:  'entrada/videos_para_processar.csv',
  OUTPUT_CSV: 'saida/descricoes_geradas.csv',
  FRAMES_DIR: 'frames',

  // Manter frames após processamento?
  KEEP_FRAMES: false,
};

// ── Utilitários ──────────────────────────────────────────────

function log(msg)  { process.stdout.write(`[INFO]  ${msg}\n`); }
function warn(msg) { process.stdout.write(`[WARN]  ${msg}\n`); }
function err(msg)  { process.stderr.write(`[ERRO]  ${msg}\n`); }

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** Parse CSV simples (respeita campos com aspas e vírgulas) */
function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];

  const headers = splitLine(lines[0]);
  return lines.slice(1).map(line => {
    const vals = splitLine(line);
    const obj = {};
    headers.forEach((h, i) => { obj[h.trim()] = (vals[i] || '').trim(); });
    return obj;
  }).filter(r => Object.values(r).some(v => v));
}

function splitLine(line) {
  const res = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { inQ = !inQ; }
    else if (c === ',' && !inQ) { res.push(cur); cur = ''; }
    else cur += c;
  }
  res.push(cur);
  return res;
}

/** Escapa campo para CSV */
function csvField(v) {
  const s = String(v ?? '');
  return (s.includes(',') || s.includes('"') || s.includes('\n'))
    ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Converte imagem para base64 */
function toBase64(filePath) {
  return fs.readFileSync(filePath).toString('base64');
}

/** Verifica se ffmpeg está instalado */
function checkFFmpeg() {
  try {
    execSync('ffmpeg -version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Download de arquivo via URL (http/https) */
function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const file  = fs.createWriteStream(dest);
    proto.get(url, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        file.close();
        fs.unlinkSync(dest);
        return downloadFile(res.headers.location, dest).then(resolve).catch(reject);
      }
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(); });
    }).on('error', e => { fs.unlinkSync(dest); reject(e); });
  });
}

// ── Extração de Frames ───────────────────────────────────────

/**
 * Extrai 3 frames de um vídeo via ffmpeg.
 * @returns {string[]} caminhos dos frames gerados
 */
function extractFrames(videoId, videoUrl, framesDir) {
  const idDir = path.join(framesDir, `ID_${videoId}`);
  fs.mkdirSync(idDir, { recursive: true });

  const framePaths = [];
  const labels = ['inicio', 'meio', 'fim'];

  for (let i = 0; i < CONFIG.FRAME_TIMES.length; i++) {
    const t    = CONFIG.FRAME_TIMES[i];
    const dest = path.join(idDir, `frame_${labels[i]}.jpg`);

    const result = spawnSync('ffmpeg', [
      '-ss', String(t),
      '-i',  videoUrl,
      '-vframes', '1',
      '-q:v', String(CONFIG.FRAME_QUALITY),
      '-y',
      dest
    ], { timeout: 30000, encoding: 'utf8' });

    if (result.status !== 0 || !fs.existsSync(dest)) {
      warn(`Frame ${labels[i]} falhou para ID ${videoId} (t=${t}s)`);
      continue;
    }

    framePaths.push(dest);
  }

  return framePaths;
}

// ── Prompt para a IA ─────────────────────────────────────────

const PROMPT = `Com base nas imagens anexadas (frames do vídeo), descreva a cena em português e em inglês.

A descrição deve ser detalhada, incluindo:
- Ambiente (onde se passa)
- Elementos principais (o que aparece)
- Cores e iluminação
- Sensação transmitida (calma, alegria, paz, etc.)

Responda SOMENTE no formato abaixo, sem texto adicional:
PT: [descrição em português]
EN: [descrição em inglês]`;

// ── Parser da resposta da IA ──────────────────────────────────

function parseAIResponse(text) {
  const ptMatch = text.match(/PT:\s*(.+?)(?:\n|EN:|$)/s);
  const enMatch = text.match(/EN:\s*(.+?)(?:\n|$)/s);

  const pt = ptMatch ? ptMatch[1].trim().replace(/^["']|["']$/g, '') : '';
  const en = enMatch ? enMatch[1].trim().replace(/^["']|["']$/g, '') : '';

  return { pt, en };
}

// ── Gemini API ───────────────────────────────────────────────

async function describeWithGemini(framePaths) {
  if (!CONFIG.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY não configurada.');

  const parts = [{ text: PROMPT }];

  for (const fp of framePaths) {
    if (!fs.existsSync(fp)) continue;
    parts.push({
      inline_data: {
        mime_type: 'image/jpeg',
        data: toBase64(fp)
      }
    });
  }

  const body = JSON.stringify({
    contents: [{ parts }]
  });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${CONFIG.GEMINI_API_KEY}`;

  const response = await fetchJSON('POST', url, body, {
    'Content-Type': 'application/json'
  });

  const text = response?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!text) throw new Error('Gemini retornou resposta vazia.');
  return parseAIResponse(text);
}

// ── Claude API ───────────────────────────────────────────────

async function describeWithClaude(framePaths) {
  if (!CONFIG.CLAUDE_API_KEY) throw new Error('CLAUDE_API_KEY não configurada.');

  const content = [];

  // Adicionar frames como imagens base64
  for (const fp of framePaths) {
    if (!fs.existsSync(fp)) continue;
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/jpeg',
        data: toBase64(fp)
      }
    });
  }

  content.push({ type: 'text', text: PROMPT });

  const body = JSON.stringify({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 1024,
    messages: [{ role: 'user', content }]
  });

  const response = await fetchJSON('POST', 'https://api.anthropic.com/v1/messages', body, {
    'Content-Type':      'application/json',
    'x-api-key':         CONFIG.CLAUDE_API_KEY,
    'anthropic-version': '2023-06-01'
  });

  const text = response?.content?.[0]?.text || '';
  if (!text) throw new Error('Claude retornou resposta vazia.');
  return parseAIResponse(text);
}

// ── HTTP helper ───────────────────────────────────────────────

function fetchJSON(method, url, body, headers) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const proto  = parsed.protocol === 'https:' ? https : http;
    const data   = Buffer.from(body, 'utf8');

    const req = proto.request({
      hostname: parsed.hostname,
      port:     parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path:     parsed.pathname + parsed.search,
      method,
      headers: {
        ...headers,
        'Content-Length': data.length
      }
    }, res => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(raw);
          if (res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${JSON.stringify(json?.error || json)}`));
          } else {
            resolve(json);
          }
        } catch {
          reject(new Error(`Resposta inválida (status ${res.statusCode}): ${raw.slice(0, 200)}`));
        }
      });
    });

    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// ── Pipeline principal ────────────────────────────────────────

async function processVideo(row, index, total) {
  const { ID, url } = row;
  log(`[${index}/${total}] Processando ID: ${ID}`);

  // 1. Extrair frames
  let framePaths;
  try {
    framePaths = extractFrames(ID, url, CONFIG.FRAMES_DIR);
  } catch (e) {
    warn(`Falha ao extrair frames para ID ${ID}: ${e.message}`);
    return { ID, Descricao_Cena_PT: 'ERRO_FRAME', Descricao_Cena_EN: 'FRAME_ERROR' };
  }

  if (framePaths.length === 0) {
    warn(`Nenhum frame extraído para ID ${ID}. Verifique a URL e o ffmpeg.`);
    return { ID, Descricao_Cena_PT: 'ERRO_SEM_FRAMES', Descricao_Cena_EN: 'NO_FRAMES_ERROR' };
  }

  log(`  → ${framePaths.length} frame(s) extraído(s)`);

  // 2. Chamar IA
  let pt = '', en = '';
  try {
    const result = CONFIG.PROVIDER === 'claude'
      ? await describeWithClaude(framePaths)
      : await describeWithGemini(framePaths);
    pt = result.pt;
    en = result.en;
    log(`  → PT: ${pt.slice(0, 80)}...`);
  } catch (e) {
    warn(`Falha na chamada à IA para ID ${ID}: ${e.message}`);
    pt = `ERRO_IA: ${e.message.slice(0, 100)}`;
    en = `AI_ERROR: ${e.message.slice(0, 100)}`;
  }

  // 3. Limpar frames (se configurado)
  if (!CONFIG.KEEP_FRAMES) {
    try {
      const idDir = path.join(CONFIG.FRAMES_DIR, `ID_${ID}`);
      fs.rmSync(idDir, { recursive: true, force: true });
    } catch (_) {}
  }

  return { ID, Descricao_Cena_PT: pt, Descricao_Cena_EN: en };
}

async function main() {
  console.log('');
  console.log('════════════════════════════════════════');
  console.log('  DescricaoCena — Gerador de Descrições ');
  console.log('════════════════════════════════════════');
  console.log(`  Provedor: ${CONFIG.PROVIDER.toUpperCase()}`);
  console.log('');

  // Verificar ffmpeg
  if (!checkFFmpeg()) {
    err('ffmpeg não encontrado. Instale com: sudo apt install ffmpeg');
    process.exit(1);
  }

  // Verificar CSV de entrada
  if (!fs.existsSync(CONFIG.INPUT_CSV)) {
    err(`Arquivo de entrada não encontrado: ${CONFIG.INPUT_CSV}`);
    err('Crie o arquivo com colunas ID e url, um vídeo por linha.');
    process.exit(1);
  }

  // Verificar chave de API
  const apiKey = CONFIG.PROVIDER === 'claude' ? CONFIG.CLAUDE_API_KEY : CONFIG.GEMINI_API_KEY;
  if (!apiKey) {
    err(`Chave de API não configurada para ${CONFIG.PROVIDER.toUpperCase()}.`);
    err(`Defina a variável de ambiente ${CONFIG.PROVIDER.toUpperCase()}_API_KEY ou edite CONFIG no script.`);
    process.exit(1);
  }

  // Criar pastas necessárias
  fs.mkdirSync('saida',         { recursive: true });
  fs.mkdirSync(CONFIG.FRAMES_DIR, { recursive: true });

  // Ler CSV de entrada
  const csvText = fs.readFileSync(CONFIG.INPUT_CSV, 'utf8');
  const rows    = parseCSV(csvText).filter(r => r.ID && r.url);

  if (rows.length === 0) {
    err('Nenhuma linha válida encontrada no CSV de entrada (precisa das colunas ID e url).');
    process.exit(1);
  }

  log(`${rows.length} vídeo(s) para processar`);
  log(`Saída: ${CONFIG.OUTPUT_CSV}`);
  console.log('');

  // Verificar se já existe CSV de saída (retomar de onde parou)
  let existingResults = {};
  if (fs.existsSync(CONFIG.OUTPUT_CSV)) {
    const existing = parseCSV(fs.readFileSync(CONFIG.OUTPUT_CSV, 'utf8'));
    existing.forEach(r => { if (r.ID) existingResults[r.ID] = r; });
    log(`Retomando: ${Object.keys(existingResults).length} já processado(s)`);
  }

  // Processar
  const results = [];
  for (const [i, row] of rows.entries()) {
    // Pular se já processado com sucesso
    if (existingResults[row.ID] &&
        !existingResults[row.ID].Descricao_Cena_PT.startsWith('ERRO')) {
      log(`[${i+1}/${rows.length}] ID ${row.ID} — já processado, pulando`);
      results.push(existingResults[row.ID]);
      continue;
    }

    const result = await processVideo(row, i + 1, rows.length);
    results.push(result);

    // Salvar progresso após cada vídeo
    saveOutput(results);

    // Pausa para evitar rate limit
    if (i < rows.length - 1) await sleep(CONFIG.DELAY_MS);
  }

  // Salvar resultado final
  saveOutput(results);

  console.log('');
  console.log('════════════════════════════════════════');
  log(`Concluído! ${results.length} descrição(ões) gerada(s)`);
  log(`Arquivo salvo: ${CONFIG.OUTPUT_CSV}`);
  console.log('════════════════════════════════════════');
  console.log('');
  console.log('Próximos passos:');
  console.log('  1. Abra a planilha matriz universal');
  console.log('  2. Use PROCV para puxar as descrições:');
  console.log(`     =PROCV(ID; [${CONFIG.OUTPUT_CSV}]A:C; 2; 0)  → Descricao_Cena_PT`);
  console.log(`     =PROCV(ID; [${CONFIG.OUTPUT_CSV}]A:C; 3; 0)  → Descricao_Cena_EN`);
  console.log('');
}

function saveOutput(results) {
  const header = 'ID,Descricao_Cena_PT,Descricao_Cena_EN\n';
  const body   = results.map(r =>
    `${csvField(r.ID)},${csvField(r.Descricao_Cena_PT)},${csvField(r.Descricao_Cena_EN)}`
  ).join('\n');
  fs.writeFileSync(CONFIG.OUTPUT_CSV, header + body, 'utf8');
}

main().catch(e => {
  err(e.message);
  process.exit(1);
});
