// Pure helpers: shared by the runtime and offline tests.
export function makeRegion(a, b, dimension) {
    const n = [a?.x,a?.y,a?.z,b?.x,b?.y,b?.z];
    if (!n.every(Number.isFinite) || typeof dimension !== 'string') throw Error('Invalid corners');
    const r = {minX:Math.floor(Math.min(a.x,b.x)),maxX:Math.floor(Math.max(a.x,b.x)),minZ:Math.floor(Math.min(a.z,b.z)),maxZ:Math.floor(Math.max(a.z,b.z)),minY:Math.floor(Math.min(a.y,b.y))-6,maxY:Math.floor(Math.max(a.y,b.y))+16,dimension};
    const w=r.maxX-r.minX+1, d=r.maxZ-r.minZ+1;
    if(w<7||d<7||w>64||d>64) throw Error('Territory must be 7–64 blocks on each side');
    return r;
}
export function inside(r,p,dimension=r?.dimension,margin=0) {
    return !!r&&!!p&&[p.x,p.y,p.z].every(Number.isFinite)&&dimension===r.dimension&&Math.floor(p.x)>=r.minX+margin&&Math.floor(p.x)<=r.maxX-margin&&Math.floor(p.z)>=r.minZ+margin&&Math.floor(p.z)<=r.maxZ-margin&&Math.floor(p.y)>=r.minY&&Math.floor(p.y)<=r.maxY;
}
export function inventory(bot) {
    const counts={};for(const item of bot.inventory.items()) counts[item.name]=(counts[item.name]||0)+item.count;return counts;
}
export function count(bot,name){return inventory(bot)[name]||0;}
export function housePlan(origin,material) {
    const out=[]; const add=(x,y,z)=>out.push({x:origin.x+x,y:origin.y+y,z:origin.z+z,material});
    for(let y=0;y<2;y++) for(let z=0;z<5;z++)for(let x=0;x<5;x++){
        if(x!==0&&x!==4&&z!==0&&z!==4)continue;
        if(x===2&&z===0)continue; // permanent two-block-high exit
        add(x,y,z);
    }
    // Perimeter first; subsequent rings always have an adjacent support.
    for(let ring=0;ring<=2;ring++)for(let z=ring;z<5-ring;z++)for(let x=ring;x<5-ring;x++)if(x===ring||x===4-ring||z===ring||z===4-ring)add(x,2,z);
    return out;
}
export function validateChoice(raw,allowed){try{const x=JSON.parse(raw);return typeof x?.choice==='string'&&allowed.includes(x.choice)?x.choice:null;}catch{return null;}}
export function validatePlanQueue(raw,allowed){
    if(!Array.isArray(allowed)||!allowed.length||typeof raw!=='string')return null;
    const text=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim();
    let parsed=null;
    try{parsed=JSON.parse(text);}catch{
        const start=text.indexOf('{'), end=text.lastIndexOf('}');
        if(start>=0&&end>start){try{parsed=JSON.parse(text.slice(start,end+1));}catch{return null;}}
    }
    if(!parsed||typeof parsed!=='object')return null;
    const rawSteps=Array.isArray(parsed.steps)?parsed.steps:Array.isArray(parsed.plan)?parsed.plan:typeof parsed.choice==='string'?[parsed.choice]:[];
    const seen=new Set(), steps=[];
    for(const item of rawSteps){
        const name=typeof item==='string'?item.trim():(typeof item?.action==='string'?item.action.trim():'');
        if(name&&allowed.includes(name)&&!seen.has(name)){seen.add(name);steps.push(name);if(steps.length>=4)break;}
    }
    if(!steps.length)return null;
    const goal=typeof parsed.goal==='string'?parsed.goal.trim().slice(0,120):'';
    return {goal,steps};
}
export function numberOfBatches(missing,output){if(!Number.isSafeInteger(missing)||missing<1||!Number.isSafeInteger(output)||output<1)throw Error('Invalid recipe count');return Math.ceil(missing/output);}
export function stopPhrase(t){return /^(?:усатый[,.!\s]+)?(?:стоп|остановись|прекрати|хватит|стой|отмена|останови работу|не двигайся|!stop)(?:[, ]+пожалуйста)?(?:[.!?\s]+)?$/iu.test(t.trim());}
export function normalizeIntent(t){return String(t).toLowerCase().replace(/ё/g,'е').trim();}
