// Liga as conferências em sombra ao leitor (issue #638). I/O fino: busca equivalências (cache curto) e o retrato
// das reservas do dia, chama o módulo puro e só LOGA `bot_conferencia_reprovaria`. Não há tabela de eventos do bot
// adequada (bot_observations é conversa), então fica a linha JSON nomeada. Nunca lança.

import { lugaresNasCidades } from "./agenteFerramentas.ts";
import { type PedidoLidoEmSombra, conferenciasEmSombra, montarRetrato } from "./conferenciaSombraPura.ts";
import { paraEquivalencias } from "./equivalenciasDeLugar.ts";
import type { Equivalencia } from "./lugarConhecidoPura.ts";
import type { ReservaDoDia } from "./reservaIrmaPura.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

let eqCache: { em: number; v: Equivalencia[] } | null = null;
const CACHE_MS = 5 * 60 * 1000;

/** Tabela editável pela equipe; sem a tabela (migração 149 não aplicada) ou com erro, o mapa embutido. */
export async function equivalencias(): Promise<Equivalencia[]> {
  if (eqCache && Date.now() - eqCache.em < CACHE_MS) return eqCache.v;
  let v: Equivalencia[];
  try {
    const { data, error } = await supabaseAdmin.from("equivalencias_de_lugar").select("termo, ponto, ambiguo, ativo").eq("ativo", true);
    v = paraEquivalencias(error ? null : data);
  } catch {
    v = paraEquivalencias(null);
  }
  eqCache = { em: Date.now(), v };
  return v;
}

/** Reservas vivas do dia (só as colunas que a conferência usa). Avaliação: o que existia antes da marca. */
export async function retratoDoDia(data: string, antesDe?: string): Promise<ReservaDoDia[]> {
  let q = supabaseAdmin
    .from("reservations")
    .select("status, customers(name, phone, phone_secondary), trips!inner(trip_date, direction)")
    .eq("trips.trip_date", data)
    .neq("type", "encomenda")
    .is("deleted_at", null)
    .limit(1000);
  q = antesDe ? q.lt("created_at", antesDe).or(`status.neq.cancelada,cancelled_at.gte.${antesDe}`) : q.neq("status", "cancelada");
  const { data: linhas } = await q;
  const r = montarRetrato((linhas ?? []) as never[]);
  return antesDe ? r.map((x) => ({ ...x, status: null })) : r;
}

export async function conferenciasEmSombraDoLeitor(c: {
  conversa: number;
  pedidos: PedidoLidoEmSombra[];
  telefone: string;
  nomeDoCliente?: string | null;
  bairros: { neighborhood: string }[];
  locaisDeOutros: string[];
  antesDe?: string;
}): Promise<void> {
  try {
    if (!c.pedidos.length) return;
    const eq = await equivalencias();
    // lugares das cidades por texto do embarque (só quando o código não sabe o lado), consultados antes
    const lugares = new Map<string, boolean>();
    for (const p of c.pedidos) {
      const t = [p.endereco, p.bairro].filter(Boolean).join(" ");
      if (t.trim().length >= 3 && !lugares.has(t)) lugares.set(t, (await lugaresNasCidades(t)).length > 0);
    }
    const dias = new Map<string, ReservaDoDia[]>();
    for (const d of new Set(c.pedidos.map((p) => p.data).filter((d): d is string => !!d))) dias.set(d, await retratoDoDia(d, c.antesDe));
    const reprovacoes = conferenciasEmSombra({
      pedidos: c.pedidos,
      telefone: c.telefone,
      nomeDoCliente: c.nomeDoCliente,
      ctx: { bairros: c.bairros, locaisDeOutros: c.locaisDeOutros, lugarNaBase: (t) => lugares.get(t) ?? false },
      equivalencias: eq,
      retratoDoDia: (d) => dias.get(d) ?? [],
    });
    for (const r of reprovacoes) console.log(JSON.stringify({ evento: "bot_conferencia_reprovaria", conversa: c.conversa, ...r }));
  } catch (err) {
    console.log(JSON.stringify({ evento: "bot_aviso", aviso: "conferencia_sombra_falhou", erro: String(err).slice(0, 200) }));
  }
}
