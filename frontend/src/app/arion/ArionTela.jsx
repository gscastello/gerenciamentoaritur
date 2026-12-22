import { Skeleton } from "../../ui/motion/index.js";

// PROVISÓRIO (passo 2.2, issue #841): só o título e o esqueleto; a tela de verdade entra no passo 3.4.
export default function ArionTela() {
  return (
    <section className="arion-tela p-4 grid gap-3" aria-label="Arion">
      <h2 className="text-lg font-semibold">Arion</h2>
      <Skeleton height={72} rounded={16} />
      <Skeleton height={60} rounded={28} />
    </section>
  );
}
