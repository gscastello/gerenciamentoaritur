/**
 * Porta de cruzamento da cidade da Volta (issue #841): espelho PURO de `fn_veredito_da_cidade`
 * (database/237-porta-de-cruzamento.sql). Serve para o motor perguntar ANTES de tentar gravar; o banco confere depois.
 * Os casos de teste são os mesmos do teste SQL (database/tests/53-porta-de-cruzamento.sql, CASOS-INICIO/CASOS-FIM).
 * Ainda não está ligado a nenhum motor.
 */

export type Cidade = "pirapemas" | "cantanhede";
export type Veredito = "concorda" | "discorda" | "ambiguo" | "sem_evidencia";
type Parcial = "nada" | "concorda" | "fraca" | "discorda" | "ambiguo";

export type Evidencias = {
  lugares?: Partial<Record<Cidade, number>>;
  costume?: Partial<Record<Cidade, number>>;
  /** costume fixado pela equipe (customer_habitual_addresses); vence o histórico */
  cadastro?: string | null;
};

export type VereditoDaCidade = {
  veredito: Veredito;
  cliente_disse: boolean;
  bot_pode_gravar: boolean;
  lugar: Parcial;
  costume: Parcial;
  motivo: string;
  opcoes: Cidade[];
};

const OPCOES: Cidade[] = ["pirapemas", "cantanhede"];
const OUTRA: Record<string, Cidade> = { pirapemas: "cantanhede", cantanhede: "pirapemas" };

export function vereditoDaCidade(
  evid: Evidencias,
  escolhida: string,
  prova: { cliente_disse?: boolean },
): VereditoDaCidade {
  const outra = OUTRA[escolhida];
  if (!outra) {
    return {
      veredito: "sem_evidencia", cliente_disse: false, bot_pode_gravar: false, lugar: "nada", costume: "nada",
      motivo: "cidade_fora_da_regra", opcoes: OPCOES,
    };
  }
  const n = (o: Partial<Record<Cidade, number>> | undefined, c: string) => Number(o?.[c as Cidade] ?? 0);
  const lo = n(evid.lugares, escolhida), lx = n(evid.lugares, outra);
  const co = n(evid.costume, escolhida), cx = n(evid.costume, outra);
  const cadastro = evid.cadastro || null;

  const lugar: Parcial = lo === 0 && lx === 0 ? "nada"
    : (lx === 0 && lo >= 2) || (lo >= 3 && lo >= 3 * lx) ? "concorda"
    : lx === 0 && lo === 1 ? "fraca"
    : lx >= 2 && lx >= 3 * lo ? "discorda"
    : "ambiguo";
  const costume: Parcial = cadastro ? (cadastro === escolhida ? "concorda" : "discorda")
    : co === 0 && cx === 0 ? "nada"
    : cx === 0 || co >= 3 * cx ? "concorda"
    : co === 0 || cx >= 3 * co ? "discorda"
    : "ambiguo";

  const tem = (p: Parcial) => lugar === p || costume === p;
  const veredito: Veredito = tem("discorda") ? (tem("concorda") ? "ambiguo" : "discorda")
    : lugar === "ambiguo" && costume === "concorda" && lo >= lx ? "concorda"
    : tem("ambiguo") ? "ambiguo"
    : tem("concorda") ? "concorda"
    : "sem_evidencia";

  const disse = prova.cliente_disse === true;
  const forte = lx >= 10 && lo === 0;
  return {
    veredito, cliente_disse: disse, bot_pode_gravar: veredito === "concorda" || (disse && !forte), lugar, costume,
    motivo: disse && forte ? "cliente_disse_contra_evidencia_forte" : disse ? "cliente_disse" : veredito,
    opcoes: OPCOES,
  };
}
