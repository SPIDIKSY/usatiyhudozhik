import * as skills from '../library/skills.js';
import * as mc from '../../utils/mcdata.js';
import { assertActionOwner, cancellable } from '../action_context.js';
import { toolResult } from '../tool_result.js';
import { count, inventory, numberOfBatches, housePlan } from './policy.js';
import { allowedAt, inHomeZone, safeFloor } from './territory.js';
import { Vec3 } from 'vec3';

const woodLog=/^(?:oak|birch|spruce|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|poplar)_log$/;
const woodPlanks=/^(?:oak|birch|spruce|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|poplar)_planks$/;
const air=b=>b?.name==='air'||b?.name==='cave_air';
const SOFT_DECOR=new Set(['short_grass','tall_grass','grass','fern','large_fern','dead_bush','snow','dandelion','poppy','blue_orchid','allium','azure_bluet','red_tulip','orange_tulip','white_tulip','pink_tulip','oxeye_daisy','cornflower','lily_of_the_valley','pink_petals','leaf_litter','wildflowers','bush','short_dry_grass','tall_dry_grass']);
const clearable=b=>air(b)||SOFT_DECOR.has(b?.name);
async function clearDecorBlock(bot,block){if(block&&!air(block)){try{await bot.dig(block);}catch{return false;}}return true;}
const allowedGather=n=>woodLog.test(n)||['cobblestone','coal','coal_ore','deepslate_coal_ore','dirt','sand','gravel','stone','raw_iron','iron_ore','deepslate_iron_ore','raw_copper','copper_ore','deepslate_copper_ore','raw_gold','gold_ore','deepslate_gold_ore'].includes(n);
const sourceOf=n=>({coal:'coal_ore',raw_iron:'iron_ore',raw_copper:'copper_ore',raw_gold:'gold_ore',stone:'stone'})[n]||n;
export function nearby(bot,test,range=32,limit=32,extra=()=>true){
    return bot.findBlocks({matching:b=>b&&test(b),maxDistance:range,count:Math.max(limit,256)}).map(p=>bot.blockAt(p)).filter(b=>b&&allowedAt(bot,b.position)&&test(b)&&extra(b)).slice(0,limit);
}
export function woodTypes(bot){
    const inv=inventory(bot);const seen=nearby(bot,b=>woodLog.test(b.name),32,24);
    const names=[...Object.keys(inv).filter(woodPlanks.test.bind(woodPlanks)).map(n=>n.replace('_planks','_log')),...Object.keys(inv).filter(woodLog.test.bind(woodLog)),...seen.map(b=>b.name)];
    return [...new Set(names)].sort((a,b)=>((inv[b]||0)*4+(inv[b.replace('_log','_planks')]||0))-((inv[a]||0)*4+(inv[a.replace('_log','_planks')]||0)));
}
function check(bot, ctx = null){
    assertActionOwner(bot);
    if(bot.interrupt_code || ctx?.isAborted?.()) throw Object.assign(Error('Действие прервано'), { code: 'interrupted' });
    if(bot.hudojnikRegion&&!bot.hudojnikManualMode&&!bot.hudojnikFreeRoam&&!allowedAt(bot,bot.entity?.position))throw Error('Вышел за границу острова');
}
export async function gather(bot,name,amount,ctx=null){
    if(!Number.isSafeInteger(amount)||amount<1||amount>64||!allowedGather(name))return toolResult('blocked','Неподдерживаемый ресурс или неверное количество','bad_args');
    const before=count(bot,name);let last='';let attempts=0;
    const source=sourceOf(name);
    while(count(bot,name)-before<amount&&attempts++<Math.min(amount+2,20)){
        check(bot,ctx);
        const old=count(bot,name);
        const result=await skills.collectBlockResult(bot,source,1);
        last=result.text;
        check(bot,ctx);
        if(count(bot,name)<=old)break;
    }
    const got=Math.max(0,count(bot,name)-before);
    return toolResult(got>=amount?'ok':got?'partial':'blocked',`Добыто ${got} из ${amount}: ${name}. ${got>=amount?'':last}`,'gather_result',{item:name,gained:got,requested:amount});
}
export function findFlat(bot,size=1,range=10){
    const p=bot.entity.position.floored();
    const offsets=[];for(let dx=-range;dx<=range;dx++)for(let dz=-range;dz<=range;dz++)offsets.push([dx,dz]);
    offsets.sort((a,b)=>Math.hypot(...a)-Math.hypot(...b));
    for(const [dx,dz] of offsets)for(const dy of [0,1,-1,2,-2,3,-3,4,-4,5,-5,6,-6]){
        const origin=p.offset(dx,dy,dz);if(!inHomeZone(bot,origin,1)||!inHomeZone(bot,origin.offset(size-1,2,size-1),1))continue;let ok=true;
        for(let x=0;x<size&&ok;x++)for(let z=0;z<size&&ok;z++){
            const q=origin.offset(x,0,z);
            const h=bot.hudojnikHouse;
            if(size===1&&h&&q.x>=h.x&&q.x<=h.x+4&&q.z>=h.z&&q.z<=h.z+4){ok=false;continue;}
            if(!allowedAt(bot,q,1)||!safeFloor(bot.blockAt(q.offset(0,-1,0)))||![0,1,2].every(y=>clearable(bot.blockAt(q.offset(0,y,0)))))ok=false;
        }
        if(ok)return origin;
    }
    return null;
}
function recipeOptions(bot,name){return (mc.getItemCraftingRecipes(name)||[]).filter(([ings,r])=>Object.keys(ings).length&&Number.isSafeInteger(r.craftedCount)&&r.craftedCount>0);}
// Recipe graph uses actual registry recipes. Bounded recursion, cycles rejected, no arbitrary code or destructive reverse recipes.
export async function ensureItem(bot,name,target,ctx={steps:0,stack:new Set(),wood:null},execCtx=null){
    check(bot,execCtx);if(count(bot,name)>=target)return true;
    if(++ctx.steps>70||ctx.stack.has(name)||ctx.stack.size>=10||target>128)return false;
    if(!bot.registry.itemsByName[name])return false;
    ctx.stack.add(name);
    try{
        if(allowedGather(name)&&name!=='stone'){
            if((name==='cobblestone'||name.endsWith('_ore')||name.startsWith('raw_')||name==='coal')&&!bot.inventory.items().some(i=>i.name.endsWith('_pickaxe'))){if(!await ensureItem(bot,'wooden_pickaxe',1,ctx,execCtx))return false;}
            if(['raw_iron','raw_copper','iron_ore','copper_ore'].includes(name)&&!bot.inventory.items().some(i=>/^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name))){if(!await ensureItem(bot,'stone_pickaxe',1,ctx,execCtx))return false;}
            if(['raw_gold','gold_ore'].includes(name)&&!bot.inventory.items().some(i=>/^(iron|diamond|netherite)_pickaxe$/.test(i.name)))return false;
            await gather(bot,name,Math.min(64,target-count(bot,name)),execCtx);return count(bot,name)>=target;
        }
        if(name==='stone')return false; // Requires smelting or silk touch, never pretend cobblestone is stone.
        const inv=inventory(bot); const wood=ctx.wood||(ctx.wood=woodTypes(bot)[0]?.replace('_log',''));
        const options=recipeOptions(bot,name).filter(([ings])=>!Object.keys(ings).some(n=>ctx.stack.has(n)||/(?:_block$|^stripped_|_wood$)/.test(n)&&!inv[n]));
        const score=([ings])=>Object.entries(ings).reduce((s,[n,c])=>s+(inv[n]>=c?10:0)+(wood&&n.startsWith(wood+'_')?5:0)-(n==='bamboo'?1:0),0);
        options.sort((a,b)=>score(b)-score(a));
        for(const [ings,out] of options.slice(0,5)){
            check(bot,execCtx);if(count(bot,name)>=target)return true;const batches=numberOfBatches(target-count(bot,name),out.craftedCount);
            let ready=true;
            for(const [ingredient,n] of Object.entries(ings)){
                if(!await ensureItem(bot,ingredient,n*batches,ctx,execCtx)){ready=false;break;}
            }
            if(!ready)continue;
            const id=bot.registry.itemsByName[name].id;
            let table=null;let recipes=bot.recipesFor(id,null,1,null)||[];
            if(!recipes.length){
                if(!(bot.recipesFor(id,null,1,true)||[]).length)continue;
                table=nearby(bot,b=>b.name==='crafting_table',12,4)[0];
                if(!table){
                    if(!await ensureItem(bot,'crafting_table',1,ctx,execCtx))continue;
                    const pos=findFlat(bot,1,5);if(!pos)continue;
                    if(!await skills.placeBlock(bot,'crafting_table',pos.x,pos.y,pos.z,'bottom',true))continue;
                    table=bot.blockAt(pos);if(table?.name!=='crafting_table')continue;
                }
                if(bot.entity.position.distanceTo(table.position)>3.5)await skills.goToPosition(bot,table.position.x,table.position.y,table.position.z,2);
                for(const [ingredient,n] of Object.entries(ings))if(!await ensureItem(bot,ingredient,n*batches,ctx,execCtx)){ready=false;break;}
                if(!ready)continue;
                recipes=bot.recipesFor(id,null,1,table)||[];
            }
            for(const recipe of recipes){
                check(bot,execCtx);const before=count(bot,name);if(before>=target)return true;
                const times=numberOfBatches(target-before,recipe.result?.count||out.craftedCount);
                const needs={};for(const d of recipe.delta||[]){if(d.count<0&&d.id>=0){const n=bot.registry.items[d.id]?.name;if(n)needs[n]=(needs[n]||0)-d.count;}}
                if(!Object.keys(needs).length)Object.assign(needs,mc.ingredientsFromPrismarineRecipe(recipe));
                const current=inventory(bot);const capacity=Math.min(...Object.entries(needs).filter(([,n])=>n>0).map(([k,n])=>Math.floor((current[k]||0)/n)));
                const n=Math.min(times,capacity,32);if(!Number.isSafeInteger(n)||n<1)continue;
                bot.emit("mining_progress",{message:`Крафт: ${name}, ${n} партий`});
                await cancellable(bot,()=>bot.craft(recipe,n,table),30000);
                check(bot,execCtx);if(count(bot,name)>=target)return true;
                if(count(bot,name)>before)break;
            }
            if(count(bot,name)>=target)return true;
        }
        return false;
    }finally{ctx.stack.delete(name);}
}
export async function makeItem(bot,name,amount,execCtx=null){
    if(!Number.isSafeInteger(amount)||amount<1||amount>64||!bot.registry.itemsByName[name])return toolResult('blocked','Invalid item or amount','bad_args');
    const before=count(bot,name);let error='';try{await ensureItem(bot,name,before+amount,undefined,execCtx);}catch(e){if(bot.interrupt_code||execCtx?.isAborted?.())throw e;error=e.message;}
    const made=Math.max(0,count(bot,name)-before);
    return toolResult(made>=amount?'ok':made?'partial':'blocked',`Получено ${made} из ${amount}: ${name}.${error?' '+error:''}`,'craft_result',{item:name,gained:made,requested:amount});
}
export async function giveAll(bot,player,execCtx=null){
    if(!bot.players[player]?.entity)return toolResult('blocked','Игрок не рядом.','player_not_found');
    const snapshot=inventory(bot);const received={};let remaining={...snapshot};
    for(const [name,n] of Object.entries(snapshot)){
        check(bot,execCtx);if(!await skills.giveToPlayer(bot,name,player,n))break;
        received[name]=n;delete remaining[name];
    }
    const complete=!Object.keys(remaining).length;
    return toolResult(complete?'ok':Object.keys(received).length?'partial':'blocked',complete?'Отдал все предметы из рюкзака.':`Передано ${Object.keys(received).length} из ${Object.keys(snapshot).length} видов предметов. Остальное не подтверждено.`,'give_all',{received,remaining});
}
export function plannedHouse(bot){const pos=findFlat(bot,5,bot.hudojnikRegion?32:12);const wood=woodTypes(bot)[0];return pos&&wood?{x:pos.x,y:pos.y,z:pos.z,material:wood.replace('_log','_planks')}:null;}
export function houseProgress(bot,house){if(!house)return {done:0,total:55};const plan=housePlan(house,house.material);return {done:plan.filter(p=>bot.blockAt(new Vec3(p.x,p.y,p.z))?.name===p.material).length,total:plan.length};}
export async function buildHouseStep(bot,house,execCtx=null){
    const plan=housePlan(house,house.material);let placed=0;
    const missing=plan.filter(p=>bot.blockAt(new Vec3(p.x,p.y,p.z))?.name!==p.material);
    if(!missing.length)return toolResult('ok','Дом достроен');
    if(!await ensureItem(bot,house.material,Math.min(8,missing.length),undefined,execCtx))return toolResult('blocked','Не хватает досок на дом');
    for(const p of missing){
        check(bot,execCtx);if(placed>=5||!count(bot,p.material))break;
        const pos=new Vec3(p.x,p.y,p.z), block=bot.blockAt(pos);
        if(!allowedAt(bot,pos,1)||!clearable(block))return toolResult('blocked','Место под дом занято другим блоком');
        await clearDecorBlock(bot,block);
        check(bot,execCtx);
        if(!await skills.placeBlock(bot,p.material,p.x,p.y,p.z,'bottom',true)||bot.blockAt(pos)?.name!==p.material)break;
        placed++;
    }
    return toolResult(placed?'ok':'blocked',`Дом: поставлено ${placed} блоков`,null,{placed});
}
export async function plantOne(bot,execCtx=null){
    check(bot,execCtx);
    const sapling=bot.inventory.items().find(i=>i.name.endsWith('_sapling')&&i.name!=='pale_oak_sapling'&&i.name!=='dark_oak_sapling');
    if(!sapling)return toolResult('blocked','Нет саженцев');
    const soil=nearby(bot,b=>['grass_block','dirt'].includes(b.name),16,64,b=>inHomeZone(bot,b.position,2)&&clearable(bot.blockAt(b.position.offset(0,1,0)))&&[2,3,4,5].every(y=>air(bot.blockAt(b.position.offset(0,y,0))))).find(b=>!bot.hudojnikHouse||Math.abs(b.position.x-(bot.hudojnikHouse.x+2))>4||Math.abs(b.position.z-(bot.hudojnikHouse.z+2))>4);
    if(!soil)return toolResult('blocked','Нет безопасного места для саженца');
    const p=soil.position.offset(0,1,0);
    await clearDecorBlock(bot,bot.blockAt(p));
    check(bot,execCtx);
    await skills.placeBlock(bot,sapling.name,p.x,p.y,p.z,'bottom',true);
    const planted=bot.blockAt(p)?.name===sapling.name;
    return toolResult(planted?'ok':'blocked',planted?'Саженец посажен':'Не удалось посадить саженец');
}

export async function fishOne(bot,execCtx=null){
    check(bot,execCtx);
    if(!await ensureItem(bot,'fishing_rod',1,undefined,execCtx))return toolResult('blocked','Для рыбалки нужны удочка и нить');
    const water=nearby(bot,b=>b.name==='water',12,64).find(b=>air(bot.blockAt(b.position.offset(0,1,0)))&&[[-1,0],[1,0],[0,-1],[0,1]].some(([x,z])=>safeFloor(bot.blockAt(b.position.offset(x,0,z)))&&air(bot.blockAt(b.position.offset(x,1,z)))&&allowedAt(bot,b.position.offset(x,1,z))));
    if(!water)return toolResult('blocked','Рядом на острове нет воды с берегом');
    const shore=[[-1,0],[1,0],[0,-1],[0,1]].map(([x,z])=>water.position.offset(x,1,z)).find(p=>allowedAt(bot,p)&&safeFloor(bot.blockAt(p.offset(0,-1,0)))&&air(bot.blockAt(p))&&air(bot.blockAt(p.offset(0,1,0))));
    if(!shore)return toolResult('blocked','Нет доступного берега для рыбалки');
    await skills.goToPosition(bot,shore.x,shore.y,shore.z,0.8);
    check(bot,execCtx);if(bot.entity.position.distanceTo(shore)>2)return toolResult('blocked','Не дошёл до берега');
    const rod=bot.inventory.items().find(i=>i.name==='fishing_rod');if(!rod)return toolResult('blocked','Удочка пропала');
    const before=inventory(bot);await bot.equip(rod,'hand');await bot.lookAt(water.position.offset(0.5,0.9,0.5),true);
    check(bot,execCtx);
    await cancellable(bot,()=>bot.fish(),55000,()=>bot.stopFishing?.());
    check(bot,execCtx);const got=['cod','salmon','pufferfish','tropical_fish'].reduce((n,k)=>n+Math.max(0,count(bot,k)-(before[k]||0)),0);
    return toolResult(got?'ok':'partial',got?'Поймал рыбу':'Рыбалка прошла без улова');
}

export async function placeStation(bot,itemName){
    if(count(bot,itemName)<1)return toolResult('blocked',`Нет предмета ${itemName}`);
    if(nearby(bot,b=>b.name===itemName,18,1,b=>inHomeZone(bot,b.position)).length>0)return toolResult('ok',`${itemName} уже стоит на базе`);
    const pos=findFlat(bot,1,8);
    if(!pos)return toolResult('blocked',`Не нашёл место для ${itemName}`);
    await clearDecorBlock(bot,bot.blockAt(pos));
    await skills.placeBlock(bot,itemName,pos.x,pos.y,pos.z,'bottom',true);
    const placed=bot.blockAt(pos)?.name===itemName;
    return toolResult(placed?'ok':'blocked',placed?`Поставил ${itemName} на базе`:`Не удалось поставить ${itemName}`);
}

export async function placeBaseTorch(bot){
    if(count(bot,'torch')<1)return toolResult('blocked','Нет факелов');
    if(nearby(bot,b=>b.name==='torch'||b.name==='wall_torch',8,1).length>0)return toolResult('ok','Рядом уже светло');
    const pos=findFlat(bot,1,5);
    if(!pos)return toolResult('blocked','Нет места для факела');
    await clearDecorBlock(bot,bot.blockAt(pos));
    await skills.placeBlock(bot,'torch',pos.x,pos.y,pos.z,'bottom',true);
    const placed=bot.blockAt(pos)?.name==='torch';
    return toolResult(placed?'ok':'blocked',placed?'Поставил факел на базе':'Не удалось поставить факел');
}
