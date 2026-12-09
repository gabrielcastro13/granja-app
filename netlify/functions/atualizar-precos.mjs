// SmartEggs — Função AGENDADA do Netlify: lê o preço do dia em ovoonline.com.br e grava em precos_referencia (Supabase).
// Roda 4x por dia (08:15, 11:15, 14:15 e 17:15 no horário de Brasília). É idempotente: o mesmo dia só atualiza a hora da conferência.
// Variáveis de ambiente (Netlify > Site configuration > Environment variables):
//   SUPABASE_SERVICE_KEY  (obrigatória) chave "service_role" do Supabase (Project Settings > API). NUNCA coloque no index.html.
//   SUPABASE_URL          (opcional)    padrão: https://xxjdjtydpbmtikdaxobv.supabase.co

const SITE_URLS = [
  'https://www.ovoonline.com.br/?:=estatisticas&tt=atd',
  'http://www.ovoonline.com.br/?:=estatisticas&tt=atd',
];

const PRODUTOS = [
  // chave, unidade, padrão do texto (o 1º "R$" depois do nome é o valor do dia), faixa aceita (proteção contra layout alterado)
  { chave: 'ovo_extra',   unidade: 'caixa 30 dúzias', obrigatorio: true,  min: 40,  max: 600,   re: /Ovos\s+tipo\s+Extra.{0,160}?R\$\s*([\d.]+,\d{1,2})/i },
  { chave: 'farelo_soja', unidade: 'tonelada',        obrigatorio: true,  min: 500, max: 10000, re: /Farelo\s+de\s+soja.{0,120}?R\$\s*([\d.]+,\d{1,2})/i },
  { chave: 'milho',       unidade: 'saca 60 kg',      obrigatorio: false, min: 20,  max: 300,   re: /Milho\s+sc\b.{0,120}?R\$\s*([\d.]+,\d{1,2})/i },
];

function htmlParaTexto(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ');
}

const brNum = (s) => Number(s.replace(/\./g, '').replace(',', '.'));
const isoDeBR = (d) => d.slice(6, 10) + '-' + d.slice(3, 5) + '-' + d.slice(0, 2);

// Devolve { data: 'AAAA-MM-DD', precos: [{produto, valor, unidade}] } do bloco mais recente da página.
export function extrairPrecos(html, hojeIso = new Date().toISOString().slice(0, 10)) {
  const txt = htmlParaTexto(html);
  const achados = PRODUTOS.map((p) => {
    const m = p.re.exec(txt);
    return m ? { p, idx: m.index, valor: brNum(m[1]) } : { p, idx: -1, valor: null };
  });
  const comValor = achados.filter((a) => a.idx >= 0);
  if (!comValor.length) throw new Error('Nenhum preço encontrado: o layout do site mudou?');

  // data do bloco = a MAIOR data que aparece logo antes da primeira linha de preço (o cabeçalho pode trazer também "há 30 dias"/"há 1 ano")
  const ini = Math.min(...comValor.map((a) => a.idx));
  const janela = txt.slice(Math.max(0, ini - 160), ini);
  const datas = [...janela.matchAll(/\b(\d{2}\/\d{2}\/\d{4})\b/g)].map((m) => isoDeBR(m[1])).sort();
  if (!datas.length) throw new Error('Data do bloco de preços não encontrada: o layout do site mudou?');
  const data = datas[datas.length - 1];

  const dias = (Date.parse(hojeIso) - Date.parse(data)) / 86400000;
  if (dias < -1 || dias > 15) throw new Error('Data do bloco fora do esperado (' + data + '): o layout do site mudou?');

  const precos = [];
  for (const a of achados) {
    if (a.idx < 0) {
      if (a.p.obrigatorio) throw new Error('Preço obrigatório não encontrado: ' + a.p.chave);
      continue;
    }
    if (!(a.valor >= a.p.min && a.valor <= a.p.max)) throw new Error('Valor fora da faixa para ' + a.p.chave + ': ' + a.valor);
    precos.push({ produto: a.p.chave, valor: a.valor, unidade: a.p.unidade });
  }
  return { data, precos };
}

async function baixarPagina() {
  let ultimoErro;
  for (const url of SITE_URLS) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'SmartEggs/1.0 (uso interno; 4 consultas por dia)' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = await r.arrayBuffer();
      const cs = /charset=([^;\s]+)/i.exec(r.headers.get('content-type') || '')?.[1] || 'windows-1252';
      return new TextDecoder(cs.toLowerCase() === 'utf-8' ? 'utf-8' : 'windows-1252').decode(buf);
    } catch (e) {
      ultimoErro = e;
    }
  }
  throw new Error('Não foi possível abrir o site: ' + (ultimoErro?.message || ultimoErro));
}

export default async () => {
  const chave = process.env.SUPABASE_SERVICE_KEY;
  const base = process.env.SUPABASE_URL || 'https://xxjdjtydpbmtikdaxobv.supabase.co';
  if (!chave) {
    console.error('Falta a variável de ambiente SUPABASE_SERVICE_KEY');
    return new Response('sem SUPABASE_SERVICE_KEY', { status: 500 });
  }
  try {
    const { data, precos } = extrairPrecos(await baixarPagina());
    const agora = new Date().toISOString();
    const linhas = precos.map((p) => ({ data, produto: p.produto, valor: p.valor, unidade: p.unidade, fonte: 'ovoonline.com.br', atualizado_em: agora }));
    const r = await fetch(base + '/rest/v1/precos_referencia?on_conflict=data,produto', {
      method: 'POST',
      headers: { apikey: chave, Authorization: 'Bearer ' + chave, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(linhas),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error('Supabase respondeu ' + r.status + ': ' + (await r.text()).slice(0, 300));
    console.log('Preços gravados (' + data + '): ' + precos.map((p) => p.produto + '=' + p.valor).join(' · '));
    return new Response(JSON.stringify({ ok: true, data, precos }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    console.error('Falha ao atualizar preços:', e.message || e);
    return new Response('erro: ' + (e.message || e), { status: 500 });
  }
};

// Cron em UTC: 11:15, 14:15, 17:15 e 20:15 UTC = 08:15, 11:15, 14:15 e 17:15 em Brasília
export const config = { schedule: '15 11,14,17,20 * * *' };
