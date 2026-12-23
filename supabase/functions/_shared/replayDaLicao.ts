// supabase/functions/_shared/replayDaLicao.ts
//
// Modo `registrar_replay` da Edge Function `assistente` (#841, plano 4.4): o dono cola na tela de lições o relatório
// `~/.simulador/relatorios/licao-<id>.json` e o servidor o grava com `fn_licao_registrar_replay` (só service_role).
// O ator é sempre o admin da sessão (o corpo nunca traz ator).
//
// O que o BANCO revalida (database/205): objeto com os 9 campos, veredito entre os 4 conhecidos, contagens numéricas >= 0,
// rep de 0 a 5, `codigo` = 64 hex minúsculos, `aprovado` exige casos > 0 e erros_nova <= erros_base, e a lição existir.
// O que NINGUÉM revalida: se o relatório veio mesmo de uma rodada do simulador. `codigo` é só formato; um admin mal-intencionado
// poderia colar "aprovado" inventado. Aceito porque quem cola é o dono (admin) e o replay fica preso ao md5 do texto da lição.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
export const TAMANHO_MAXIMO = 256 * 1024;
const VEREDITOS = ["aprovado", "erro_novo", "sem_efeito_no_simulador", "incompleto"];
const CAMPOS = ["veredito", "base_sha", "rodada", "casos", "erros_base", "erros_nova", "rep", "em", "codigo", "motivo"];

export type Relatorio = {
  veredito: string;
  base_sha: string;
  rodada: string;
  casos: number;
  erros_base: number;
  erros_nova: number;
  rep: number;
  em: string;
  codigo: string;
  motivo?: string;
};
export type PedidoDeReplay = { ok: true; licaoId: string; relatorio: Relatorio } | { ok: false; status: number; mensagem: string };

const falha = (mensagem: string, status = 400): PedidoDeReplay => ({ ok: false, status, mensagem });
const inteiro = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
const texto = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;

export function lerPedidoDeReplay(body: unknown): PedidoDeReplay {
  // biome-ignore lint/suspicious/noExplicitAny: corpo vindo do app
  const b = (body ?? {}) as any;
  const licaoId = typeof b.licao_id === "string" ? b.licao_id.trim() : "";
  if (!UUID.test(licaoId)) return falha("Lição inválida.");
  const r = b.relatorio;
  if (r === null || typeof r !== "object" || Array.isArray(r)) return falha("O relatório precisa ser o objeto do arquivo licao-<id>.json.");
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(r)).length;
  } catch {
    return falha("Relatório ilegível.");
  }
  if (bytes > TAMANHO_MAXIMO) return falha("Relatório grande demais (máximo 256 KB). Cole só o arquivo licao-<id>.json.", 413);
  const extra = Object.keys(r).filter((k) => !CAMPOS.includes(k));
  if (extra.length) return falha(`Campo desconhecido no relatório: ${extra[0].slice(0, 40)}.`);
  for (const k of CAMPOS.slice(0, 9)) if (!(k in r) || r[k] === null) return falha(`Falta o campo ${k} no relatório.`);
  if (!VEREDITOS.includes(r.veredito)) return falha("Veredito desconhecido no relatório.");
  for (const k of ["base_sha", "rodada", "em"]) if (!texto(r[k], 200)) return falha(`Campo ${k} inválido no relatório.`);
  for (const k of ["casos", "erros_base", "erros_nova"]) if (!inteiro(r[k], 1_000_000)) return falha(`Campo ${k} precisa ser um número inteiro, 0 ou mais.`);
  if (!inteiro(r.rep, 5)) return falha("Campo rep precisa ser um inteiro de 0 a 5.");
  if (typeof r.codigo !== "string" || !HEX64.test(r.codigo)) return falha("O código do relatório precisa ter 64 caracteres hexadecimais minúsculos.");
  if ("motivo" in r && r.motivo !== null && !texto(r.motivo, 500)) return falha("Campo motivo inválido no relatório.");
  const relatorio: Relatorio = {
    veredito: r.veredito, base_sha: r.base_sha, rodada: r.rodada, casos: r.casos, erros_base: r.erros_base,
    erros_nova: r.erros_nova, rep: r.rep, em: r.em, codigo: r.codigo, ...(r.motivo ? { motivo: r.motivo } : {}),
  };
  return { ok: true, licaoId, relatorio };
}

const MOTIVOS: Record<string, string> = {
  caderno_indisponivel: "CADERNO_INDISPONIVEL: o simulador não tinha o caderno do atendente; refaça o passo 2 do replay.",
  licao_nao_chegou_ao_pedido: "Nenhum caso testado tocou o assunto da lição; inclua casos do assunto dela.",
};
export const motivoEmPortugues = (m?: string | null) => (m ? (MOTIVOS[m] ?? m) : null);

const MENSAGENS: Record<string, string> = {
  REPLAY_INVALIDO: "O banco recusou o relatório: ",
  LICAO_NAO_ENCONTRADA: "Lição não encontrada.",
};

export type ResultadoDoReplay = {
  success: boolean;
  codigo: string | null;
  veredito: string | null;
  liberado: boolean;
  motivo_texto: string | null;
  message: string;
};

// biome-ignore lint/suspicious/noExplicitAny: retorno da função do banco
type Chamar = (rpc: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;

/** Grava pelo banco e devolve o veredito/erro do banco, em português. O veredito mostrado é o que o banco gravou, não o do navegador. */
export async function registrarReplay(chamar: Chamar, licaoId: string, relatorio: Relatorio): Promise<ResultadoDoReplay> {
  const motivo_texto = motivoEmPortugues(relatorio.motivo);
  try {
    const { data, error } = await chamar("fn_licao_registrar_replay", { p_licao: licaoId, p_replay: relatorio });
    if (error || !data) {
      return { success: false, codigo: "FALHOU", veredito: null, liberado: false, motivo_texto, message: `Não consegui gravar o replay: ${String(error?.message ?? "sem resposta").slice(0, 200)}` };
    }
    if (data.success !== true) {
      const codigo = String(data.codigo ?? "FALHOU");
      const base = MENSAGENS[codigo];
      const message = codigo === "REPLAY_INVALIDO" ? `${base}${String(data.message ?? "").slice(0, 200)}` : (base ?? String(data.message ?? "Não consegui gravar o replay.").slice(0, 200));
      return { success: false, codigo, veredito: null, liberado: false, motivo_texto, message };
    }
    const veredito = String(data.veredito ?? "");
    return { success: true, codigo: null, veredito, liberado: veredito === "aprovado", motivo_texto, message: veredito === "aprovado" ? "Replay aprovado e gravado." : `Replay gravado, mas não libera a lição (${veredito}).` };
  } catch (e) {
    return { success: false, codigo: "FALHOU", veredito: null, liberado: false, motivo_texto, message: `Não consegui gravar o replay: ${String(e).slice(0, 200)}` };
  }
}
