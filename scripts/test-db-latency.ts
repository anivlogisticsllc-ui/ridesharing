
import { prisma } from "../lib/prisma";

async function main() {
  console.log("\n=== Sequential queries ===");

  for (let i = 1; i <= 5; i++) {
    const start = performance.now();

    await prisma.$queryRaw`SELECT 1`;

    console.log(
      `Query ${i}: ${(performance.now() - start).toFixed(1)} ms`
    );
  }

  console.log("\n=== 20 concurrent queries ===");

  const batchStart = performance.now();

  const results = await Promise.all(
    Array.from({ length: 20 }, async (_, index) => {
      const start = performance.now();

      await prisma.$queryRaw`SELECT 1`;

      return {
        query: index + 1,
        milliseconds: performance.now() - start,
      };
    })
  );

  for (const result of results) {
    console.log(
      `Query ${result.query}: ${result.milliseconds.toFixed(1)} ms`
    );
  }

  console.log(
    `Total concurrent batch: ${(performance.now() - batchStart).toFixed(1)} ms`
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
