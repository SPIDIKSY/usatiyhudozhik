import { inside } from './policy.js';
const installed=new WeakSet();
const region=bot=>bot.hudojnikRegion;
const islandFenced=bot=>Boolean(region(bot) && !bot.hudojnikManualMode && !bot.hudojnikReflexActive && !bot.hudojnikFreeRoam);
const NATURAL_RESOURCE_RE=/(?:_log|_wood|_leaves|_ore|^stone$|^deepslate$|^cobblestone$|^dirt$|^grass_block$|^coarse_dirt$|^rooted_dirt$|^sand$|^red_sand$|^gravel$|^clay$|^sandstone$|^granite$|^diorite$|^andesite$|^tuff$|^calcite$|^coal_block$|^sugar_cane$|^cactus$|^pumpkin$|^melon$|^wheat$|^carrots$|^potatoes$|^beetroots$|^bamboo$|^snow$|^snow_block$|^ice$|^mycelium$|^podzol$)/i;
export const isNaturalResourceBlock=name=>Boolean(name && NATURAL_RESOURCE_RE.test(String(name)));
export const inHomeZone=(bot,p,margin=0)=>!region(bot)||inside(region(bot),p,bot.game?.dimension,margin);
export const allowedAt=(bot,p,margin=0)=>!islandFenced(bot)||inside(region(bot),p,bot.game?.dimension,margin);
function assertPosition(bot,p){if(!allowedAt(bot,p))throw Error('Вышел за границу острова');}
function assertDigAllowed(bot,block){
    const dim=bot.game?.dimension||'overworld';
    if(block?.position && bot.harness3?.assetRegistry?.isProtectedBlock?.(block.position,dim))throw Error('Защищённая постройка');
    if(islandFenced(bot)){assertPosition(bot,bot.entity?.position);assertPosition(bot,block?.position);return;}
    if(region(bot) && bot.hudojnikFreeRoam && !bot.hudojnikManualMode && block?.position && !inHomeZone(bot,block.position)){
        if(!isNaturalResourceBlock(block.name))throw Error('Снаружи базы нельзя ломать искусственные блоки');
    }
}
function assertPlaceAllowed(bot,targetPos){
    if(islandFenced(bot)){assertPosition(bot,bot.entity?.position);assertPosition(bot,targetPos);return;}
    if(region(bot) && bot.hudojnikFreeRoam && !bot.hudojnikManualMode && targetPos && !inHomeZone(bot,targetPos)){
        throw Error('Постоянное строительство только внутри домашней зоны');
    }
}
const badFloor=new Set(['water','lava','bubble_column','fire','soul_fire','powder_snow','magma_block','cactus','campfire','soul_campfire']);
export const safeFloor=b=>!!b&&b.boundingBox==='block'&&!badFloor.has(b.name)&&!b.name.endsWith('_leaves');
function configure(bot,m){
    if(!islandFenced(bot)||!m)return m;
    m.canDig=false;m.allow1by1towers=false;m.allowParkour=false;m.allowFreeMotion=false;m.scafoldingBlocks=[];m.maxDropDown=2;m.liquidCost=100;
    if(!m.hudojnikFence){
        m.hudojnikFence=true;
        const exclude=b=>!b?.position||!allowedAt(bot,b.position)||badFloor.has(b.name)?100:0;
        m.exclusionAreasStep=[...(m.exclusionAreasStep||[]),exclude];
        m.exclusionAreasBreak=[...(m.exclusionAreasBreak||[]),()=>100];
        m.exclusionAreasPlace=[...(m.exclusionAreasPlace||[]),()=>100];
    }
    return m;
}
export function installTerritoryGuard(bot){
    if(installed.has(bot))return;installed.add(bot);
    for(const name of ['dig','activateBlock','openContainer','openChest','openFurnace']){
        const old=bot[name];if(typeof old!=='function')continue;
        bot[name]=function(block,...args){
            if(name==='dig'){
                assertDigAllowed(bot,block);
                if(bot.getControlState?.('sneak'))bot.setControlState?.('sneak',false);
            }
            else if(islandFenced(bot)){assertPosition(bot,bot.entity?.position);assertPosition(bot,block?.position);}
            return old.call(this,block,...args);
        };
    }
    const place=bot.placeBlock;
    bot.placeBlock=function(ref,face,...args){
        if(region(bot))assertPlaceAllowed(bot,ref?.position?.plus(face));
        return place.call(this,ref,face,...args);
    };
    const pf=bot.pathfinder;
    for(const name of ['setMovements','getPathTo','getPathFromTo']){
        const old=pf[name];if(typeof old!=='function')continue;
        pf[name]=function(m,...args){return old.call(this,configure(bot,m),...args);};
    }
    const chat=bot.chat;bot.chat=function(message,...args){if(region(bot)&&typeof message==='string'&&message.startsWith('/'))throw Error('Server commands disabled in island mode');return chat.call(this,message,...args);};
    const setGoal=pf.setGoal;
    pf.setGoal=function(goal,...args){if(goal&&islandFenced(bot))assertPosition(bot,bot.entity?.position);return setGoal.call(this,goal,...args);};
    const goto=pf.goto;
    pf.goto=function(goal,...args){if(islandFenced(bot))assertPosition(bot,bot.entity?.position);return goto.call(this,goal,...args);};
}
