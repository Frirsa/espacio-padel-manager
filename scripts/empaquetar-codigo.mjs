import {readFileSync, readdirSync, lstatSync, mkdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {zipSync,strToU8} from "fflate";

const root=process.cwd();
const treeDirs=new Set(["app","components","lib","public","supabase","tests","scripts","docs"]);
const rootFiles=new Set([".gitignore","AGENTS.md","CLAUDE.md","LICENSE","README.md","eslint.config.mjs","next.config.ts","package-lock.json","package.json","postcss.config.mjs","tsconfig.json","vercel.json"]);
const allowed=(name)=>{
 const parts=name.split("/");
 if(parts.some(p=>p===".."||p==="node_modules"||p.startsWith(".env")||p==="__pycache__"||p==="credentials"||p==="secrets"||p==="private"||p==="coverage"))return false;
 if(/\.(pem|key|p12|pfx|crt|cer|log|zip|bundle|pyc)$/i.test(name)||/client_secret|service.account|credential/i.test(name))return false;
 return parts.length===1 ? rootFiles.has(name) : treeDirs.has(parts[0])&&parts.every(p=>!p.startsWith("."));
};
function walk(dir,base=""){
 return readdirSync(dir,{withFileTypes:true}).flatMap(x=>{
  const name=base+x.name;
  if(x.isSymbolicLink()||!allowed(name))return [];
  return x.isDirectory()?walk(path.join(dir,x.name),name+"/"):[name];
 });
}
// A deployment checkout contains committed sources; when Git is present, use
// exactly its tracked paths and additionally reject any secret/config paths.
let names;
try{names=execFileSync("git",["ls-files","-z"],{cwd:root,stdio:["ignore","pipe","ignore"]}).toString().split("\0").filter(Boolean).filter(allowed);}
catch{names=[...rootFiles].filter(n=>{try{return lstatSync(path.join(root,n)).isFile()}catch{return false}});for(const d of treeDirs){try{names.push(...walk(path.join(root,d),d+"/"))}catch(e){if(e.code!=="ENOENT")throw e}}}
const archive={};
for(const name of [...new Set(names)].sort()){
 const file=path.join(root,name), stat=lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink())throw new Error("Ruta de código no válida: "+name);
 archive[name]=new Uint8Array(readFileSync(file));
}
for(const required of ["package.json","package-lock.json","next.config.ts","app/copias/page.tsx","app/api/copias/codigo/route.ts","scripts/preparar_restauracion.py","scripts/restaurar_fotos.cjs","docs/copia-integral.md"])
 if(!archive[required])throw new Error("Falta código necesario en la copia: "+required);
let commit=process.env.VERCEL_GIT_COMMIT_SHA;
if(!commit){try{commit=execFileSync("git",["rev-parse","HEAD"],{cwd:root,stdio:["ignore","pipe","ignore"]}).toString().trim()}catch{commit="no-disponible"}}
if(!/^[a-f0-9]{40,64}$/.test(commit??""))commit="no-disponible";
archive["VERSION_COPIA.json"]=strToU8(JSON.stringify({commit,compilado_en:new Date().toISOString(),archivos:Object.keys(archive).length},null,2));
mkdirSync(path.join(root,".copia-integral"),{recursive:true});
writeFileSync(path.join(root,".copia-integral","codigo.zip"),zipSync(archive,{level:6}),{mode:0o600});
console.log("Código de recuperación preparado:",Object.keys(archive).length,"archivos");
