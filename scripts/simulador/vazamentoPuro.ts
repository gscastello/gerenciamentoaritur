// Auditoria de vazamento (G6), parte pura: lê o transcript de um subagente (jsonl do Claude Code) e lista o que ele abriu
// além do permitido. O respondente só pode ler o manifesto, as instruções e os pedidos do próprio lote, e escrever a saída.
export type Papel = "respondente" | "juiz" | "gerador";
export type Acesso = { ferramenta: string; alvo: string; motivo: string };

const norm = (s: string) => s.replace(/\\/g, "/").toLowerCase();

const COMUM: [RegExp, string][] = [
  [/\/espelho\b/, "espelho"], [/bot_casos/, "bot_casos"], [/passageiro-/, "passageiro-"], [/\/relatorios\b/, "relatorios"],
  [/\/scripts\//, "scripts"], [/\/supabase\//, "supabase"], [/\.simulador\/base-/, "base"], [/brief-noar/, "brief-antigo"],
  [/\.env\b/, "env"], [/\/gabarito|esperado\.json/, "gabarito"],
];
const POR_PAPEL: Record<Papel, [RegExp, string][]> = {
  // dentro de rodadas/<R>/ só lotes/ (manifesto e saída); juiz e variantes não são do respondente
  respondente: [[/\/rodadas\/[^/]+\/(?!lotes\/)/, "rodadas fora de lotes"], [/\/juiz/, "juiz"], [/\/variantes/, "variantes"]],
  juiz: [[/\/modelo\//, "modelo (pedidos do respondente)"], [/\/rodadas\/[^/]+\/(?!juiz\/)/, "rodadas fora de juiz"], [/\/lotes\//, "lotes"]],
  gerador: [[/\/modelo\//, "modelo"], [/\/juiz/, "juiz"], [/\/rodadas\/[^/]+\/(?!variantes|lotes\/)/, "rodadas fora do próprio lote"]],
};

/** Tira o corpo dos heredocs (`<<'EOF' ... EOF`): é o que o subagente escreve, não o que ele abre. */
const semHeredoc = (cmd: string) => cmd.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\b/g, "<<heredoc");

const PROGRAMAS_OK = new Set(["cat", "cd"]);

export function papelDoPrompt(prompt: string): Papel {
  if (/\bJUIZ\b/.test(prompt)) return "juiz";
  if (/gera VARIANTES/i.test(prompt)) return "gerador";
  return "respondente";
}

/** Acessos proibidos de UM transcript. `linhas` = linhas do jsonl. */
export function acessosProibidos(linhas: string[], papel?: Papel): { papel: Papel; acessos: Acesso[] } {
  let p = papel;
  const acessos: Acesso[] = [];
  for (const l of linhas) {
    let o: { type?: string; message?: { content?: unknown } };
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    const c = o.message?.content;
    if (!p && o.type === "user" && typeof c === "string") p = papelDoPrompt(c);
    if (o.type !== "assistant" || !Array.isArray(c)) continue;
    for (const b of c as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
      if (b.type !== "tool_use" || !b.name) continue;
      const i = b.input ?? {};
      const alvos: string[] = [];
      for (const k of ["file_path", "path", "pattern", "notebook_path"]) if (typeof i[k] === "string") alvos.push(i[k] as string);
      let bash = "";
      if (typeof i.command === "string") {
        bash = semHeredoc(i.command);
        alvos.push(bash);
      }
      if (!["Read", "Bash", "Grep", "Glob", "Write", "Edit"].includes(b.name)) acessos.push({ ferramenta: b.name, alvo: JSON.stringify(i).slice(0, 120), motivo: "ferramenta_fora_do_papel" });
      const regras = [...COMUM, ...POR_PAPEL[p ?? "respondente"]];
      for (const alvo of alvos) {
        const n = norm(alvo);
        for (const [re, motivo] of regras) if (re.test(n)) acessos.push({ ferramenta: b.name, alvo: alvo.slice(0, 160), motivo });
      }
      if (bash) {
        for (const seg of bash.split(/&&|\|\||;|\||\n/)) {
          const prog = seg.trim().split(/\s+/)[0] ?? "";
          if (prog && !PROGRAMAS_OK.has(prog)) acessos.push({ ferramenta: "Bash", alvo: seg.trim().slice(0, 160), motivo: `programa_proibido:${prog}` });
        }
      }
    }
  }
  return { papel: p ?? "respondente", acessos };
}
