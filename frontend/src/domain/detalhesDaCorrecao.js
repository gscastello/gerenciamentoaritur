// Linhas extras da base de erros conhecidos (bot_correcoes), só as que existem.
/** Linhas extras da base de erros (só as que existem). */
export function detalhesDaCorrecao(c) {
  return [
    c.area === "ferramenta" ? "Falha de ferramenta" : null,
    c.modulo ? `Módulo: ${c.modulo}` : null,
    c.causa ? `Causa: ${c.causa}` : null,
    c.teste ? `Teste: ${c.teste}` : null,
    c.resultado ? `Resultado: ${c.resultado}` : null,
  ].filter(Boolean);
}
