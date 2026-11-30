// supabase/functions/_shared/celularPuro.ts
//
// Texto da notificação que vai ao celular (issue #570). Puro: sem rede, sem Deno.env.

export type Aviso = { id: string; kind: string; title: string; body?: string | null };

const LIMITE = 180;

function cortar(texto: string, limite: number): string {
  const t = texto.replace(/\s+/g, " ").trim();
  return t.length <= limite ? t : `${t.slice(0, limite - 1).trimEnd()}…`;
}

/** O que o service worker mostra. `tag` por aviso: dois avisos não se apagam um ao outro. */
export function conteudoDoCelular(aviso: Aviso) {
  return {
    title: cortar(aviso.title || "AriTur", 80),
    body: cortar(aviso.body ?? "", LIMITE),
    tag: `aviso-${aviso.id}`,
    url: "/",
  };
}

/** Aparelho que o serviço de push diz não existir mais: apagar para não tentar de novo. */
export function aparelhoMorto(status: number): boolean {
  return status === 404 || status === 410;
}
