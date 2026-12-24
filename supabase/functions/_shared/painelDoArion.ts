// supabase/functions/_shared/painelDoArion.ts
//
// Modo `painel` da Edge Function `assistente` (Fase 5, plano 5.5): junta métricas por motor, operações pendentes e sugestões
// para a aba Sistema > Arion. Só leitura e só admin. As RPCs (209/210) são só de service_role, então o frontend chega até elas
// por aqui; o ator verificado vai em p_actor e o banco confere admin de novo. A saída leva as medidas cruas ({valor, amostra,
// motivo}): o frontend escreve "sem dados"/"não medido" (nunca 0). Cada fonte que falhar vira { erro } só naquele bloco.
import { entradaDeSugestoes, sugestoesDaAnalise, type Sugestao } from "./analisePura.ts";

// biome-ignore lint/suspicious/noExplicitAny: retorno das RPCs
export type Chamar = (rpc: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;
// biome-ignore lint/suspicious/noExplicitAny: saída das RPCs
export type Fonte = { dados: any } | { erro: string };

export type PainelDoArion = { success: true; dias: number; metricas: Fonte; pendentes: Fonte; sugestoes: Sugestao[] };

export function lerDias(v: unknown): number {
  return Math.min(Math.max(Math.trunc(Number(v)) || 7, 1), 90);
}

export async function montarPainel(chamar: Chamar, ator: string, dias: number): Promise<PainelDoArion> {
  const ler = async (rpc: string, args: Record<string, unknown>): Promise<Fonte> => {
    try {
      const { data, error } = await chamar(rpc, { ...args, p_actor: ator });
      if (error || !data || data.success === false) return { erro: String(data?.message ?? error?.message ?? "indisponível").slice(0, 200) };
      return { dados: data };
    } catch (e) {
      return { erro: String(e).slice(0, 200) };
    }
  };
  const [metricas, pendentes, erros, semResposta] = await Promise.all([
    ler("rpc_arion_metricas", { p_dias: dias }),
    ler("rpc_arion_analise", { p_tema: "operacoes_pendentes", p_dias: dias }),
    ler("rpc_arion_analise", { p_tema: "erros_repetidos", p_dias: dias }),
    ler("rpc_arion_analise", { p_tema: "sem_resposta", p_dias: dias }),
  ]);
  const dado = (f: Fonte) => ("dados" in f ? f.dados : null);
  // fonte que falhou não vira "nenhuma sugestão" por engano: só as que leram entram
  const entrada = entradaDeSugestoes(dado(erros), dado(semResposta));
  return { success: true, dias, metricas, pendentes, sugestoes: sugestoesDaAnalise(entrada) };
}
