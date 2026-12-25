import FareBalances from "../../FareBalances";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { notFound } from "next/navigation";

export default async function FareRecoveryPage() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as {id?:string}|undefined)?.id;
  if (!id || !(await prisma.user.findFirst({where:{id,role:"ADMIN"},select:{id:true}}))) notFound();
  return <main className="mx-auto max-w-5xl p-6"><a href="/admin#fees" className="inline-flex rounded-full bg-slate-900 px-5 py-3 text-sm font-semibold text-white shadow hover:bg-slate-700">← Back to Admin</a><FareBalances admin /></main>;
}
