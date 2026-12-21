// supabase/functions/_shared/celularPuro.ts
//
// Texto da notificação que vai ao celular (issues #570 e #576). Puro: sem rede, sem Deno.env.
// Só a frase curta, no texto e com título vazio (#578): o celular já mostra o nome do app, e o
// título fica numa linha só (corta a frase); o texto quebra linha.
// O sino do app guarda o texto completo.

export type Aviso = {
  id: string;
  kind: string;
  title: string;
  body?: string | null;
  trip_date?: string | null;
  direction?: string | null;
  meta?: Record<string, unknown> | null;
};

const LIMITE = 180;

function cortar(texto: string, limite: number): string {
  const t = texto.replace(/\s+/g, " ").trim();
  return t.length <= limite ? t : `${t.slice(0, limite - 1).trimEnd()}…`;
}

/** "de hoje", "de amanhã" ou "de 03/12". `hoje` em AAAA-MM-DD no fuso da operação. */
function quando(data: string, hoje: string): string {
  if (data === hoje) return "de hoje";
  const amanha = new Date(`${hoje}T12:00:00Z`);
  amanha.setUTCDate(amanha.getUTCDate() + 1);
  if (data === amanha.toISOString().slice(0, 10)) return "de amanhã";
  return `de ${data.slice(8, 10)}/${data.slice(5, 7)}`;
}

/** Vagas: "Apenas 5 vagas restantes na volta de hoje!" … "A volta de hoje lotou!". */
function fraseDeVagas(aviso: Aviso, hoje: string): string | null {
  if (!aviso.trip_date || !aviso.direction) return null;
  const viagem = `${aviso.direction} ${quando(aviso.trip_date, hoje)}`;
  const restam = Number(aviso.meta?.restam);
  if (aviso.meta?.restam == null) return `A ${viagem} lotou!`;
  if (!Number.isInteger(restam) || restam < 1) return null;
  return restam === 1 ? `Apenas 1 vaga restante na ${viagem}!` : `Apenas ${restam} vagas restantes na ${viagem}!`;
}

/** Frase do celular: a de vagas; em pendência e cancelamento o texto já diz tudo; nos outros, o título. */
function frase(aviso: Aviso, hoje: string): string {
  if (aviso.kind === "lotacao") {
    const vagas = fraseDeVagas(aviso, hoje);
    if (vagas) return vagas;
  }
  if ((aviso.kind === "pendencia" || aviso.kind === "cancelamento") && aviso.body) return aviso.body;
  return aviso.title || aviso.body || "";
}

/** O que o service worker mostra. `tag` por aviso: dois avisos não se apagam um ao outro. */
export function conteudoDoCelular(aviso: Aviso, hoje: string) {
  return { title: "", body: cortar(frase(aviso, hoje), LIMITE) || "AriTur", tag: `aviso-${aviso.id}`, url: "/" };
}

/** Aparelho que o serviço de push diz não existir mais: apagar para não tentar de novo. */
export function aparelhoMorto(status: number): boolean {
  return status === 404 || status === 410;
}
