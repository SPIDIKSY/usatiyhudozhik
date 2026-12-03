import { readFileSync,writeFileSync,mkdirSync,renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { makeRegion,inside,inventory,normalizeIntent,stopPhrase,validatePlanQueue } from './policy.js';
import { installTerritoryGuard,allowedAt,inHomeZone,safeFloor } from './territory.js';
import { ensureItem,plannedHouse,houseProgress,buildHouseStep,plantOne,gather,woodTypes,fishOne,placeStation,placeBaseTorch,nearby } from './scenarios.js';
import { toolResult } from '../tool_result.js';
import * as skills from '../library/skills.js';
import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { safeFood, eat } from './requests.js';
import { HarnessRuntimeHub } from './runtime-hub.js';
import { navigateSafely } from './navigation.js';
import { MOTION_PRIORITY } from './motion-arbiter.js';
import { getPrimaryOwner } from './player-config.js';
const OWNER=getPrimaryOwner();
const PAUSE_MODES=['hunting','cowardice','item_collecting','torch_placing','elbow_room','unstuck'];
const now=()=>Date.now();
function isRegion(r){return r&&['minX','maxX','minY','maxY','minZ','maxZ'].every(k=>Number.isSafeInteger(r[k]))&&r.maxX-r.minX>=6&&r.maxX-r.minX<64&&r.maxZ-r.minZ>=6&&r.maxZ-r.minZ<64&&r.maxY>=r.minY&&typeof r.dimension==='string';}

export class IslandHarness{
    constructor(agent){
        this.agent=agent;this.bot=agent.bot;this.file=`./bots/${agent.name}/island-state.json`;
        this.state={version:1,enabled:false,region:null,house:null,completed:0,last:'',cloudDay:'',cloudCalls:0,oldModes:null};
        this.busy=false;this.manual=0;this.next=0;this.cooldowns=new Map();this.generation=0;this.first=null;this.lastPlannerAt=0;this.planQueue=[];this.planGoal='';this.lastExplore=null;
        try{const saved=JSON.parse(readFileSync(this.file,'utf8'));if(saved.version===1&&isRegion(saved.region)){this.state={...this.state,...saved};const h=this.state.house;if(h&&(!Number.isSafeInteger(h.x)||!Number.isSafeInteger(h.y)||!Number.isSafeInteger(h.z)||!/^\w+_planks$/.test(h.material)||!inside(saved.region,h)||!inside(saved.region,{x:h.x+4,y:h.y+2,z:h.z+4})))this.state.house=null;}}catch(e){if(e.code!=='ENOENT')console.warn('[Island] state ignored:',e.message);}
        installTerritoryGuard(this.bot);
        this.bot.hudojnikFreeRoam=true;
        this.applyRegion();
        if(this.state.region&&this.state.enabled&&this.state.worldIdentity&&this.bot.worldIdentity&&this.state.worldIdentity!==this.bot.worldIdentity){this.state.enabled=false;this.state.last='Пауза: другой мир';this.save();}
        this.bot.on('death',()=>{if(this.state.enabled){this.state.enabled=false;this.generation++;this.state.last='Пауза после смерти; ждёт владельца';this.save();}});
        this.bot.once('end',()=>{this.generation++;this.save();this.runtime?.dispose();});
        this.runtime=new HarnessRuntimeHub(agent);
        this.runtime.attachBot(this.bot);
        this.agent.motionArbiter=this.runtime.motionArbiter;
        console.log('[Island] ready:',this.state.enabled?'active':this.state.region?'paused':'not assigned');
    }
    save(){try{mkdirSync(dirname(this.file),{recursive:true});const tmp=this.file+'.tmp';writeFileSync(tmp,JSON.stringify(this.state,null,2));renameSync(tmp,this.file);}catch(e){console.warn('[Island] save:',e.message);}}
    applyRegion(){
        this.bot.hudojnikRegion=this.state.region||null;this.bot.hudojnikHouse=this.state.house||null;
        if(this.state.region){
            if(!this.state.oldModes)this.state.oldModes=Object.fromEntries(PAUSE_MODES.map(m=>[m,this.bot.modes.isOn(m)]));
            for(const m of PAUSE_MODES)this.bot.modes.setOn(m,false);
            this.bot.modes.setOn('cheat',false);
            if(this.bot.pathfinder.movements)this.bot.pathfinder.setMovements(this.bot.pathfinder.movements);
        }else if(this.state.oldModes){for(const [m,v] of Object.entries(this.state.oldModes))this.bot.modes.setOn(m,v);this.state.oldModes=null;}
    }
    get status(){const r=this.state.region;if(!r)return 'Остров ещё не назначен. Отметь два угла командой !islandCorner.';const h=houseProgress(this.bot,this.state.house);return `Остров ${this.state.enabled?'активен':'на паузе'}. X ${r.minX}…${r.maxX}, Z ${r.minZ}…${r.maxZ}. Дом: ${h.done}/${h.total}. Действий: ${this.state.completed}. ${this.state.last}`;}
    async pause(reason='Paused by owner'){
        this.generation++;this.planQueue=[];this.planGoal='';this.state.enabled=false;this.state.resumeTask=null;this.state.last=reason;this.agent.legacyStopGeneration++;this.agent.actions.cancelResume();
        await this.agent.self_prompter.stop(false);await this.agent.actions.stop();this.save();
    }
    async assign(a,b){
        const region=makeRegion(a,b,this.bot.game.dimension);await this.pause('Assigning territory');
        this.state.region=region;this.state.worldIdentity=this.bot.worldIdentity||null;this.state.house=null;this.state.resumeTask=null;this.state.completed=0;this.cooldowns.clear();this.state.last='Территория назначена';this.applyRegion();
        this.state.enabled=allowedAt(this.bot,this.bot.entity.position);this.next=now()+2000;this.save();
        return this.state.enabled?'Остров мой. Начинаю обустраиваться.':'Границы записал. Перемести меня внутрь и скажи «выживай самостоятельно».';
    }
    async resume(){
        if(!this.state.region)return 'Сначала отметь границы острова двумя командами !islandCorner.';
        if(this.state.worldIdentity&&this.bot.worldIdentity&&this.state.worldIdentity!==this.bot.worldIdentity)return 'Мир изменился. Отметь территорию заново.';
        await this.pause('Перезапуск развития');this.applyRegion();this.state.enabled=true;this.state.last='Развиваю остров';this.next=now()+1000;this.cooldowns.clear();this.save();
        return allowedAt(this.bot,this.bot.entity?.position)?'Ладно, займусь островом.':'Включил автономку, возвращаюсь на остров.';
    }
    async control(source,text){
        const t=normalizeIntent(text).replace(/[.!?]+$/, '').trim();const owner=source===OWNER;
        const special=/^!island(?:corner|status|pause|resume|off|\()/i.test(t)||/^!island$/i.test(t);
        if(special&&!owner)return {handled:true,text:'Территорию назначает только SPIDIDY.'};
        if(!owner)return null;
        try{
            if(t==='!islandstatus'||/^(?:усатый[, ]+)?как (?:там )?(?:твой )?остров[?!. ]*$/.test(t))return {handled:true,text:this.status,readonly:true};
            if(t==='!islandcorner'||/^(?:усатый[, ]+)?(?:отметь |запомни )?(?:первый|второй|следующий|противоположный) угол(?: острова)?$/.test(t)){
                const pos=this.bot.players[OWNER]?.entity?.position;if(!pos)return {handled:true,text:'Не вижу тебя. Подойди ближе.'};
                if(!this.first||/первый угол/.test(t)){this.first={pos:pos.clone(),dimension:this.bot.game.dimension};await this.pause('Marking territory');return {handled:true,text:'Первый угол записал. Отметь противоположный угол.'};}
                const a=this.first;if(a.dimension!==this.bot.game.dimension)throw Error('Different dimensions');const message=await this.assign(a.pos,pos);this.first=null;return {handled:true,text:message};
            }
            const m=/^!island\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)$/.exec(t);
            if(m){const y=this.bot.players[OWNER]?.entity?.position?.y??this.bot.entity.position.y;return {handled:true,text:await this.assign({x:+m[1],y,z:+m[2]},{x:+m[3],y,z:+m[4]})};}
            if(t==='!islandoff'||/(?:отвяж[иь]|убер[иь]|сброс[ьи]|забудь|сними).*(?:остров|баз[уы]|территори|привязк)/i.test(t)){await this.pause('База отвязана');this.state.region=null;this.state.house=null;this.first=null;this.applyRegion();this.save();return {handled:true,text:'Старую базу отвязал. Могу гулять свободно, а когда покажешь новое место — обоснуюсь там.'};}
            if(/(?:перенеси\s+баз|вот\s+тут.*(?:территори|остров|баз)|обоснуйся\s+(?:тут|здесь)|живи\s+(?:тут|здесь)|новая\s+баз)/i.test(t)){
                const center=this.bot.players[OWNER]?.entity?.position||this.bot.entity?.position;
                if(!center)return {handled:true,text:'Не вижу координат, подойди поближе.'};
                const a={x:Math.floor(center.x)-16,y:Math.floor(center.y),z:Math.floor(center.z)-16};
                const b={x:Math.floor(center.x)+16,y:Math.floor(center.y),z:Math.floor(center.z)+16};
                const msg=await this.assign(a,b);
                this.runtime?.assetRegistry?.seedFromIslandState?.(this.state);
                return {handled:true,text:msg};
            }
            if(stopPhrase(t)||t==='!islandpause'){await this.pause();return {handled:true,text:'Стою. Самостоятельные задачи остановлены.'};}
            if(t==='!islandresume'||/самостоятельно.*выжив|выживай.*самостоятельно|(?:продолжай|начинай).*выжив|(?:твой остров|остров твой).*(?:делай|развивай|живи|выживай)|(?:развивайся|обустраивайся).*(?:остров|сам|баз)/i.test(t))return {handled:true,text:await this.resume()};
        }catch(e){return {handled:true,text:`Не получилось: ${e.message}`};}
        return null;
    }
    async beginManual(){
        this.manual++;this.bot.hudojnikManualMode=true;this.next=now()+20000;this.generation++;
        if(this.agent.actions.currentActionLabel.startsWith('island:'))await this.agent.actions.stop();
    }
    endManual(){this.manual=Math.max(0,this.manual-1);if(this.manual===0)this.bot.hudojnikManualMode=false;this.next=now()+2500;}
    candidates(){
        const b=this.bot,inv=inventory(b),h=houseProgress(b,this.state.house),c=[];
        const tool=kind=>Object.keys(inv).some(n=>n.endsWith('_'+kind));
        const food=Object.keys(inv).some(n=>b.registry.foodsByName?.[n]&&!['rotten_flesh','spider_eye','poisonous_potato','pufferfish','chicken'].includes(n));
        if(b.food<18&&safeFood(b))c.push('eat');
        if((b.food<18||b.health<16)&&!food&&(inv.fishing_rod||(inv.string||0)>=2))c.push('fish');
        if(!tool('pickaxe'))c.push('wooden_pickaxe');
        if(!tool('axe'))c.push('wooden_axe');
        if(!inv.stone_pickaxe&&!inv.iron_pickaxe&&!inv.diamond_pickaxe&&!inv.netherite_pickaxe)c.push('stone_pickaxe');
        if(!inv.stone_axe&&!inv.iron_axe&&!inv.diamond_axe&&!inv.netherite_axe)c.push('stone_axe');
        if(!inv.stone_sword&&!inv.iron_sword&&!inv.diamond_sword&&!inv.netherite_sword)c.push('stone_sword');
        if(!this.state.house||h.done<h.total)c.push('shelter');
        if(Object.entries(inv).some(([n,v])=>n.endsWith('_sapling')&&v>0))c.push('plant');
        if(!inv.furnace&&nearby(b,bl=>bl.name==='furnace',18,1,bl=>inHomeZone(b,bl.position)).length===0)c.push('furnace');
        if(inv.furnace>0&&nearby(b,bl=>bl.name==='furnace',18,1,bl=>inHomeZone(b,bl.position)).length===0)c.push('place_furnace');
        if(!inv.chest&&nearby(b,bl=>bl.name==='chest',18,1,bl=>inHomeZone(b,bl.position)).length===0)c.push('chest');
        if(inv.chest>0&&nearby(b,bl=>bl.name==='chest',18,1,bl=>inHomeZone(b,bl.position)).length===0)c.push('place_chest');
        if((Object.entries(inv).filter(([n])=>n.endsWith('_log')).reduce((n,[,v])=>n+v,0))<8)c.push('wood');
        if(!inv.torch||inv.torch<4)c.push('torch');
        if(inv.torch>0&&nearby(b,bl=>bl.name==='torch'||bl.name==='wall_torch',8,1).length===0)c.push('place_torch');
        const hasStonePick=Boolean(inv.stone_pickaxe||inv.iron_pickaxe||inv.diamond_pickaxe||inv.netherite_pickaxe);
        if(hasStonePick&&(inv.cobblestone||0)<24)c.push('mine_stone');
        if(tool('pickaxe')&&(inv.coal||0)<8)c.push('mine_coal');
        if(hasStonePick&&(inv.raw_iron||0)+(inv.iron_ingot||0)<6)c.push('mine_iron');
        c.push('explore');
        return [...new Set(c)].filter(n=>(this.cooldowns.get(n)||0)<=now());
    }
    async choose(candidates){
        if(['eat','fish'].includes(candidates[0]))return candidates[0];
        while(this.planQueue.length){
            const queued=this.planQueue.shift();
            if(candidates.includes(queued))return queued;
        }
        const llm=this.runtime?.llmRuntime;
        const choices=candidates.filter(x=>x!=='explore');
        if(process.env.HUDOJNIK_LOCAL_PLANNER==='0'||!llm?.chat||choices.length<2||now()-this.lastPlannerAt<90000){
            return candidates[0];
        }
        this.lastPlannerAt=now();
        const tod=this.bot?.time?.timeOfDay;
        const dayPart=tod==null?'unknown':(tod<12500?'day':tod<13500?'dusk':tod<23000?'night':'dawn');
        const data={
            health:this.bot?.health,
            food:this.bot?.food,
            dayPart,
            inventory:inventory(this.bot),
            shelter:houseProgress(this.bot,this.state.house),
            lastResult:this.state.last||'',
            choices,
        };
        try{
            this.agent.hudPhase='Планирует (Qwen 30B)';
            const plannerCall=typeof llm.plan==='function'
                ? llm.plan({
                    messages:[
                        {role:'system',content:'Ты стратег долгого планирования для автономного игрока Minecraft. Составь цепочку из 2-4 последовательных шагов развития, выбирая ТОЛЬКО точные строки из choices. Учитывай время суток (перед ночью/ночью приоритет: shelter, place_torch, mine_stone), здоровье/еду, наличие верстака/печи/сундука и недавнюю ошибку lastResult (если задача недавно не удалась, не ставь её первой). Отвечай ТОЛЬКО JSON: {"goal":"короткая цель по-русски","steps":["step1","step2"]}. Никогда не придумывай свои названия задач.'},
                        {role:'user',content:JSON.stringify(data)},
                    ],
                })
                : llm.chat({
                    model:llm.plannerModel||'qwen3-coder:30b',
                    options:{keepAlive:'5m',numCtx:4096,numPredict:256,temperature:0.25,timeoutMs:65000},
                    messages:[
                        {role:'system',content:'Output JSON only: {"goal":"short Russian goal","steps":["exact choice"]}. Choose 2-4 steps strictly from choices.'},
                        {role:'user',content:JSON.stringify(data)},
                    ],
                });
            const res=await plannerCall;
            const plan=validatePlanQueue(res?.text,choices);
            if(plan){
                this.planGoal=plan.goal;
                this.planQueue=plan.steps.slice(1);
                console.log(`[Island] strategist (${res?.metrics?.model||llm.plannerModel||'planner'}, ${res?.metrics?.wallMs??'?'}ms): ${plan.steps.join(' -> ')}${this.planGoal?` | ${this.planGoal}`:''}`);
                return plan.steps[0];
            }
        }catch(e){
            console.warn('[Island] strategist fallback to local policy:',e?.message||e);
        }
        return candidates[0];
    }
    async doTask(task){
        const b=this.bot;
        if(task==='shelter'){
            if(!this.state.house){const h=plannedHouse(b);if(!h)return toolResult('blocked','Не нашёл ровную свободную площадку 5x5 с деревом');this.state.house=h;b.hudojnikHouse=h;this.save();}
            return await buildHouseStep(b,this.state.house);
        }
        if(task==='eat')return await eat(b);
        if(task==='plant')return await plantOne(b);
        if(task==='fish')return await fishOne(b);
        if(task==='place_furnace')return await placeStation(b,'furnace');
        if(task==='place_chest')return await placeStation(b,'chest');
        if(task==='place_torch')return await placeBaseTorch(b);
        if(task==='mine_stone')return await gather(b,'cobblestone',8);
        if(task==='mine_coal')return await gather(b,'coal',4);
        if(task==='mine_iron')return await gather(b,'raw_iron',3);
        if(task==='wood'){const wood=woodTypes(b)[0];return wood?await gather(b,wood,4):toolResult('blocked','Поблизости нет доступного дерева');}
        if(task==='explore'){
            const p=b.entity.position.floored();const r=this.state.region;const sites=[];
            for(let x=r.minX+1;x<r.maxX;x+=3)for(let z=r.minZ+1;z<r.maxZ;z+=3)for(const dy of [0,1,-1,2,-2]){
                const q=new Vec3(x,p.y+dy,z);if(!allowedAt(b,q,1)||!safeFloor(b.blockAt(q.offset(0,-1,0)))||b.blockAt(q)?.name!=='air'||b.blockAt(q.offset(0,1,0))?.name!=='air'||q.distanceTo(p)<4||q.distanceTo(p)>16)continue;sites.push(q);break;
            }
            const q=sites[Math.floor(Math.random()*sites.length)];if(!q)return toolResult('blocked','Нет безопасного прогруженного берега для обхода');
            await skills.goToPosition(b,q.x,q.y,q.z,1);return toolResult(b.entity.position.distanceTo(q)<=2?'ok':'blocked',b.entity.position.distanceTo(q)<=2?'Осмотрел участок острова':'Не дошёл до точки обзора');
        }
        const target=task==='torch'?4:1;const ok=await ensureItem(b,task,target);return toolResult(ok?'ok':'blocked',ok?`Проверено в рюкзаке: ${task}`:`Не хватает материалов или пути для: ${task}`);
    }
    tick(){
        void this.runtime?.runSafeReflexTick?.().catch((e)=>console.warn('[Reflex]',e?.message||e));
        if(!this.state.enabled||this.busy||this.manual||now()<this.next||!this.agent.isIdle()||this.agent.actions.resume_func||this.bot.isAlive===false)return;
        if(this.state.region&&!inHomeZone(this.bot,this.bot.entity?.position)){
            this.busy=true;const generation=this.generation;
            void this.returnToIsland(generation).catch(e=>{console.warn('[Island] return:',e.message);this.next=now()+10000;}).finally(()=>{this.busy=false;});
            return;
        }
        if((this.bot.health<=8||this.bot.food<=5)&&!safeFood(this.bot)&&!this.bot.inventory.items().some(i=>i.name==='fishing_rod'||i.name==='string')){this.next=now()+10000;this.state.last='Отдыхает: мало здоровья или еды';return;}
        this.busy=true;const generation=this.generation;
        void this.step(generation).catch(e=>{console.warn('[Island] step:',e.message);this.next=now()+10000;}).finally(()=>{this.busy=false;});
    }
    async step(generation){
        const choices=this.candidates();if(!choices.length){this.next=now()+15000;return;}
        const task=choices.includes(this.state.resumeTask)?this.state.resumeTask:await this.choose(choices);
        if(generation!==this.generation||!this.state.enabled||this.manual||!this.agent.isIdle())return;
        console.log('[Island] task:',task);this.agent.hudPhase='Остров: '+task;this.state.resumeTask=task;this.save();
        const result=await this.agent.actions.runAction('island:'+task,()=>this.doTask(task),{timeout:3});
        if(generation!==this.generation)return;
        this.state.last=String(result.message||task).slice(0,300);
        if(!result.interrupted)this.state.resumeTask=null;
        if(result.status==='ok'){this.state.completed++;this.cooldowns.set(task,now()+(task==='explore'?20000:task==='plant'?20000:2500));}
        else this.cooldowns.set(task,now()+(result.interrupted?8000:(task==='shelter'||task==='plant'?45000:25000)));
        this.next=now()+2000;this.save();console.log('[Island]',this.state.last);
    }
    async returnToIsland(generation){
        const r=this.state.region;if(!r||generation!==this.generation)return;
        const cx=Math.round((r.minX+r.maxX)/2), cz=Math.round((r.minZ+r.maxZ)/2);
        const pos=this.bot.entity?.position;
        console.log(`[Island] returning to (${cx}, ${cz}) from (${pos?Math.round(pos.x):'?'}, ${pos?Math.round(pos.y):'?'}, ${pos?Math.round(pos.z):'?'})`);
        this.bot.hudojnikManualMode=true;this.agent.hudPhase='Возвращается на базу';
        try{
            await this.agent.actions.runAction('island:return',async()=>{
                await navigateSafely(this.bot, new pf.goals.GoalNearXZ(cx,cz,6), {
                    arbiter: this.runtime?.motionArbiter,
                    assetRegistry: this.runtime?.assetRegistry,
                    owner: 'island:return',
                    priority: MOTION_PRIORITY.AUTONOMOUS,
                    reason: 'Возвращение на базу',
                    allowDig: false,
                });
            },{timeout:2});
        }finally{
            if(this.manual===0)this.bot.hudojnikManualMode=false;
        }
        const after=this.bot.entity?.position;
        console.log(`[Island] return finished at (${after?Math.round(after.x):'?'}, ${after?Math.round(after.y):'?'}, ${after?Math.round(after.z):'?'}), inside=${inHomeZone(this.bot,after)}`);
        this.next=now()+4000;
    }
}
