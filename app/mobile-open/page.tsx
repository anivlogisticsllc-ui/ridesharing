import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

const shared=["/account","/account/billing","/billing/membership"];
const destinations={
  rider:[...shared,"/rider/profile","/rider/portal","/rider/payments"],
  driver:[...shared,"/driver/profile","/driver/portal","/driver/dashboard","/driver/payments"],
};

export default async function MobileOpen({searchParams}:{
  searchParams:Promise<Record<string,string|string[]|undefined>>
}){
  const {role,to}=await searchParams;
  if((role!=="driver" && role!=="rider") || typeof to!=="string" || !destinations[role].includes(to)){
    redirect("/");
  }
  const session=await getServerSession(authOptions);
  const user=session?.user as {role?:string}|undefined;
  const callback="/mobile-open?role="+role+"&to="+encodeURIComponent(to);
  const login="/auth/login?callbackUrl="+encodeURIComponent(callback);
  if(!user)redirect(login);
  if(user.role===role.toUpperCase())redirect(to);
  return <main className="mx-auto max-w-lg p-8">
    <h1 className="text-xl font-bold">Switch browser accounts</h1>
    <p className="my-4">Your browser is signed in with a different role. Sign in with your HDRIVEN {role} account to continue.</p>
    <a className="font-semibold underline" href={login}>Sign in as a {role}</a>
  </main>;
}
