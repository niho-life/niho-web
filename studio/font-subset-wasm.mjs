// 和文の書体をサイトで使う字だけに絞る部品（studio/managed-font-subset.ts）が使う WASM を、build のときに用意する。
// - harfbuzz の subset: harfbuzzjs の harfbuzz-subset.wasm（import なし）をそのまま使う。
// - woff2 の圧縮: wawoff2 の emscripten の glue に埋め込まれた WASM を取り出し、glue を関数に包む。
//   Worker は実行時にバイト列から WASM を作れないので、WASM は module として同梱し、glue には instantiateWasm で渡す。
// どちらも版を固定した devDependency から、決まった書き換えだけで作る（書き換える箇所が見つからなければ build を止める）。
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const NAMESPACE = "niho-font-subset";
const EMBEDDED_WASM = /"data:application\/octet-stream;base64,([A-Za-z0-9+/=]+)"/u;
const NODE_CHECK = 'var ENVIRONMENT_IS_NODE=typeof process==="object"&&typeof process.versions==="object"&&typeof process.versions.node==="string";';
// Worker は要求の処理中に new Function でコードを作れない（起動時だけ許す）。embind がコードを作る2つの関数を、
// emscripten が DYNAMIC_EXECUTION=0 のときに使う、closure で同じことをする実装に置き換える。
const NAMED_FUNCTION = ['function createNamedFunction(name,body){', '(body)}'];
const NAMED_FUNCTION_STATIC = "function createNamedFunction(name,body){name=makeLegalFunctionName(name);return{[name]:function(){return body.apply(this,arguments)}}[name]}";
const INVOKER_FUNCTION = ["function craftInvokerFunction(", "var invokerFunction=new_(Function,args1).apply(null,args2);return invokerFunction}"];
const INVOKER_FUNCTION_STATIC = `function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc){
var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!")}
var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=false;
for(var i=1;i<argTypes.length;++i){if(argTypes[i]!==null&&argTypes[i].destructorFunction===undefined){needsDestructorStack=true;break}}
var returns=argTypes[0].name!=="void";var expectedArgCount=argCount-2;
return function(){if(arguments.length!==expectedArgCount){throwBindingError("function "+humanName+" called with "+arguments.length+" arguments, expected "+expectedArgCount+" args!")}
var destructors=needsDestructorStack?[]:null;var thisWired;var argsWired=[];var invokerArgs=[cppTargetFunc];
if(isClassMethodFunc){thisWired=argTypes[1].toWireType(destructors,this);invokerArgs.push(thisWired)}
for(var i=0;i<expectedArgCount;++i){argsWired[i]=argTypes[i+2].toWireType(destructors,arguments[i]);invokerArgs.push(argsWired[i])}
var rv=cppInvokerFunc.apply(null,invokerArgs);
if(needsDestructorStack){runDestructors(destructors)}else{for(var i=isClassMethodFunc?1:2;i<argTypes.length;i++){var param=i===1?thisWired:argsWired[i-2];if(argTypes[i].destructorFunction!==null){argTypes[i].destructorFunction(param)}}}
if(returns){return argTypes[0].fromWireType(rv)}}}`;

/** glue の中の、start から end までの関数1つを置き換える。ちょうど1つ見つからなければ止める。 */
function replaceFunction(source, [start, end], replacement) {
  const from = source.indexOf(start), to = from < 0 ? -1 : source.indexOf(end, from);
  if (from < 0 || to < 0 || source.indexOf(start, from + 1) >= 0) throw new Error(`wawoff2 の glue に ${start} が見つかりません（版を確かめてください）`);
  return source.slice(0, from) + replacement + source.slice(to + end.length);
}

let loaded;
/** @returns {Promise<{ harfbuzz: Uint8Array; woff2: Uint8Array; woff2Glue: string }>} */
export function fontSubsetWasm() {
  loaded ??= (async () => {
    const [harfbuzz, glue] = await Promise.all([
      readFile(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")),
      readFile(require.resolve("wawoff2/build/compress_binding.js"), "utf8")
    ]);
    const embedded = EMBEDDED_WASM.exec(glue);
    if (!embedded || glue.split(NODE_CHECK).length !== 2) throw new Error("wawoff2 の glue が想定と違います（版を確かめてください）");
    // Workers は process を持つので、Node 用の経路（fs・__dirname）に入らないよう Node 判定を外す。埋め込みの WASM は取り除く。
    // Node 用の経路にだけある require(...) は、bundle が Node の module を探さないよう、呼ぶと失敗する関数に置き換える。
    let patched = glue.replace(NODE_CHECK, "var ENVIRONMENT_IS_NODE=false;").replace(embedded[0], '""')
      .replace(/(?<![.\w$])require\(/gu, "__nihoNoRequire(");
    patched = replaceFunction(replaceFunction(patched, NAMED_FUNCTION, NAMED_FUNCTION_STATIC), INVOKER_FUNCTION, INVOKER_FUNCTION_STATIC);
    if (/new Function|new_\(Function|\beval\(/u.test(patched)) throw new Error("wawoff2 の glue にコードを作る箇所が残っています");
    // 関数の引数 Module を glue の `var Module=typeof Module!=="undefined"?Module:{};` がそのまま使う。読み込んだだけでは動かない。
    const woff2Glue = `function __nihoNoRequire(name) { throw new Error("woff2: " + name + " is not available"); }\n`
      // CommonJS・AMD への書き出し（module・exports・define）は使わないので、関数の中で未定義の変数にしておく。
      + `export function createWoff2Module(Module) {\nvar module, exports, define;\n${patched}\nreturn Module;\n}\n`;
    return { harfbuzz, woff2: Buffer.from(embedded[1], "base64"), woff2Glue };
  })();
  return loaded;
}

/**
 * `niho-font-subset:harfbuzz.wasm`・`niho-font-subset:woff2.wasm`・`niho-font-subset:woff2-glue` を解決する esbuild plugin。
 * mode "worker": WASM を outdir/font-subset/ に書き、Worker の bundle から相対 path で import する（wrangler が CompiledWasm にする）。
 * mode "binary": WASM を Uint8Array として bundle に入れる（Node のテスト用。実行時に WebAssembly.Module にする）。
 * @param {{ mode: "worker" | "binary"; outdir?: string }} options
 */
export function fontSubsetWasmPlugin({ mode, outdir }) {
  return {
    name: NAMESPACE,
    setup(build) {
      build.onResolve({ filter: new RegExp(`^${NAMESPACE}:`) }, async ({ path }) => {
        const name = path.slice(NAMESPACE.length + 1);
        if (name === "woff2-glue") return { path: name, namespace: NAMESPACE };
        if (name !== "harfbuzz.wasm" && name !== "woff2.wasm") return { errors: [{ text: `unknown ${path}` }] };
        if (mode === "binary") return { path: name, namespace: NAMESPACE };
        if (!outdir) throw new Error("fontSubsetWasmPlugin: outdir is required in worker mode");
        const bytes = (await fontSubsetWasm())[name === "harfbuzz.wasm" ? "harfbuzz" : "woff2"];
        const file = `${name.replace(/\.wasm$/u, "")}-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.wasm`;
        await mkdir(join(outdir, "font-subset"), { recursive: true });
        await writeFile(join(outdir, "font-subset", file), bytes);
        return { path: `./font-subset/${file}`, external: true };
      });
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, async ({ path }) => {
        const wasm = await fontSubsetWasm();
        if (path === "woff2-glue") return { contents: wasm.woff2Glue, loader: "js" };
        return { contents: path === "harfbuzz.wasm" ? wasm.harfbuzz : wasm.woff2, loader: "binary" };
      });
    }
  };
}
