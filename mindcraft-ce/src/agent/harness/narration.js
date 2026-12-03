// Verified action summaries. Do not send a second LLM request for a completed concrete task.
const names={birch_log:'берёзовые брёвна',oak_log:'дубовые брёвна',spruce_log:'еловые брёвна',dirt:'земля',grass_block:'дёрн',gravel:'гравий',cobblestone:'булыжник',stone:'камень',diamond_axe:'алмазный топор',wooden_pickaxe:'деревянная кирка',stone_pickaxe:'каменная кирка',iron_pickaxe:'железная кирка',wooden_axe:'деревянный топор',stone_axe:'каменный топор',stone_sword:'каменный меч',rotten_flesh:'гнилая плоть',bone:'кости',cooked_beef:'жареная говядина',phantom_membrane:'мембрана фантома',birch_sapling:'саженцы берёзы',stick:'палки',spider_eye:'паучий глаз',birch_planks:'берёзовые доски',oak_planks:'дубовые доски',crafting_table:'верстак',furnace:'печь',chest:'сундук',torch:'факелы',coal:'уголь',raw_iron:'рудное железо',iron_ingot:'железные слитки'};
export const itemLabel=n=>names[n]||String(n).replaceAll('_',' ');
export const FINAL_ACTIONS=new Set(['!gather','!makeItem','!giveAll','!givePlayer','!consume','!collectBlocks','!craftRecipe','!hitPlayer']);
export function actionReply(command,r){
    if(!r||typeof r!=='object')return 'Не получилось выполнить команду.';
    if(r.interrupted||r.status==='cancelled')return '';
    const ok=r.status==='ok';const t=String(r.message||r.text||'');
    if(command==='!giveAll')return t.startsWith('Отдал')||t.startsWith('Передано')||t.startsWith('Игрок')?t:'Не смог передать всё.';
    if(command==='!gather'||command==='!makeItem')return typeof r.gained==='number'?`${command==='!gather'?'Добыл':'Получил'} ${r.gained} из ${r.requested}: ${itemLabel(r.item)}.${ok?'':' Больше пока не вышло.'}`:'Не получилось.';
    if(command==='!collectBlocks'){
        const goods=Object.entries(r.gains||{}).map(([k,v])=>`${v} — ${itemLabel(k)}`).join(', ');
        if(goods)return `В рюкзаке прибавилось: ${goods}.${ok?'':' Не всё удалось.'}`;
        return ok?`Сломал ${r.broken??0} блоков, предметы не подтвердились.`:'Не получилось добыть. '+(/tool|harvest/i.test(t)?'Нужен инструмент.':'');
    }
    if(command==='!consume')return /food is full|сыт/i.test(t)?'Да я сытый ещё.':ok?'Поел.':'Не смог поесть.';
    if(command==='!givePlayer'){
        const m=t.match(/received (\d+)(?: of (\d+))? ([a-z0-9_]+)/i);
        return m?`Передано ${m[1]} — ${itemLabel(m[3])}.${ok?'':' Остальное не подтверждено.'}`:ok?'Предмет передан.':'Не подтвердилось, что ты получил предмет.';
    }
    if(command==='!craftRecipe')return ok?'Скрафтил.':'Не получилось скрафтить.';
    if(command==='!hitPlayer')return ok?'Ну, держи.':'Не достаю до тебя.';
    return ok?'Готово.':'Не получилось.';
}
