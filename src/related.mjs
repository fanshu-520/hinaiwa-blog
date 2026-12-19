import {parseFragment} from 'parse5';

// At build time only. No visitor profile or third-party text processing.
const words = new Intl.Segmenter('zh-Hans', {granularity:'word'});
const stop = new Set(`
就是 这个 那个 一样 怎么 什么 时候 一点 一下 今天 这些 那些 起来 还是 知道 看到 已经 一直
只有 没有 还有 这样 这样子 不过 里面 真的 后来 可以 最后 突然 一个 自己 直接 现在 可能 这次
那次 第一次 下次 一次 这回 看见 这张 那张 每次 这段 那段 这篇 那篇 之前 之后 这里 那里 那天
这天 当时 开始 终于 本来 原来 照片 画面 视频 镜头 记录 旁边 上面 下面 中间 其实 好像 不是
一起 觉得 如果 回来 然后 有点 那种 那么 一条 一张 两个 不用 一边 不到 出来 进来 所以 不同
因为 看完 为什么 这么 再看 到底 左边 右边 东西 地方 看看 时间 下来 前面 附近 带着 眼前 拍到
刚好 过来 过去 几个 一整 看着 整个 看过 这趟 再来 想到 不太 拍了 看起来 多少 记得 一段 一趟
一只 看得 一遍 一声 那一 那边 一句 跟前 几秒 手机 桌面 学会 一杯 全是 出了 反倒 坐了 只剩
第一 一路 打开 地上 下午 一颗 一道 跟着 有人 一碗 个人 胳膊 往上 刚才 出发 一盘 一双 一排
坐上 也在 拍照 走了 惦记 一块 一位 一圈 走到 左右 我的 看了 几天 怎么样 不好 过了 这条 等了
到了 看上去 吃上 吃完 第几 一份 里头 记住 粉色 拍下 看清 比较 第一个 part the and for this
that with from into are how you your was not 下了 前后 一阵 过后 那场 上去 坐着 站在
张照 这家 有些 见过 全都 今年 那时 他们 一会 看台
`.trim().split(/\s+/));

// General subject vocabulary bridges different ways of writing about the
// same thing. These are optional features, never a list of article IDs.
const subjects = [
  ['演出现场',/演唱会|音乐节|巡演|演唱会门票|抢票|舞台|看台|应援|灯光秀|开唱|大巨蛋|现场原声|live show/iu],
  ['音乐',/歌单|曲子|单曲|旋律|专辑|乐队|\bbgm\b/iu],
  ['城市交通',/港铁|地铁|电车|铁路|火车|列车|铁轨|站台|轨道交通|车厢|公交|叮叮车|电铁|车站|车窗|闸机/u],
  ['城市漫步',/街头|小巷|胡同|街道|巷口|马路|十字路|路口|街景|街拍|斑马线/u],
  ['主题乐园',/游乐园|乐园|迪士尼|港迪|环球影城|过山车|矿车|花车|漂流船|入园|园区|disney/iu],
  ['海岸',/海边|海水|海岸|沙滩|海豚|海浪|海面|海景|海风|海湾|海滩|大海|太平洋/u],
  ['登山',/山顶|高山|山腰|爬山|登山|徒步|缆车|山路|山峰|山脊|云海|雪山|登顶|山巅|山上|顶峰/u],
  ['动物',/猫|小狗|小动物|海豚|海鸥|小鸟|黑鸟|飞鸟|宠物|爪子|鸟类/u],
  ['建筑',/建筑|故宫|宫殿|古迹|古建|仪仗队|古城|寺庙|纪念堂|祈年殿|塔顶|塔尖|城楼|红墙|屋檐|中轴线|雕塑|石雕|牌坊/u],
  ['园林',/庭院|湖边|池塘|荷叶|荷花|公园|园林|湖面/u],
  ['夜景',/夜色|夜景|烟花|跨年|黄昏|日落|落日|夕阳|晚霞|夜空/u],
  ['旅行准备',/签证|拒签|护照|入境|出国|通行证|入台证|行程|机票|出发日|酒店|行李|住宿/u],
  ['天气',/气温|体感温度|寒潮|高温|低温|天气|暑热|下雪|大雪|降雪|暴雨|台风|起雾/u],
  ['咖啡与茶',/咖啡|拿铁|奶茶|美式|茶饮|乌龙茶|手冲|浓缩|抹茶|饮料|奶盖/u],
  ['饮食',/美食|夜市|餐厅|小吃|排号|拌面|炒粉|吃饭|面馆|菜品|饭店|餐馆|馄饨|拉面|便当|寿司|炒粉|烤鸭|牛肉面|卤肉饭|奶茶|甜品|吃饭/u],
  ['支付',/银行卡|信用卡|储蓄卡|借记卡|银行|汇率|汇丰|银联|返现|刷卡|现金|纸币|换汇|货币|找零|支付/u],
  ['电竞',/电竞|战队|赛点|决赛|击杀|血量|滴血|残局|狙击|一枪|战绩|比分|赛场|总冠军|联赛|职业赛|决胜|夺冠|\bfmvp\b/iu],
  ['游戏',/游戏|玩家|电竞|角色|掉血|血量|通关|战队|赛季|卡池|抽卡|手游|射击|击杀|电竞|比分|冠军|总决赛|战局|春季赛|夺冠/u],
  ['网络',/宽带|家宽|测速|带宽|网速|路由|千兆|丢包|抖动|网线|下载速度|上传速度|延迟|wifi|wi-fi|mbps|gbps/iu],
  ['服务器',/云主机|服务器|实例|机房|虚拟机|容器|运维|部署|\bvps\b|docker|linux/iu],
  ['人工智能',/人工智能|大模型|智能体|生成式|提示词|\bai\b|gpt|claude|llm|codex|gemini|deepseek|anthropic/iu],
  ['硬件',/显卡|主板|处理器|内存条|固态硬盘|散热器|显示器|机箱|装机|gpu|rtx/iu],
  ['摄影',/摄影|构图|焦距|曝光|转场|夜拍|取景|快门|变焦|相机|超广角|长焦|对焦|拍摄技巧/u],
  ['学习与工作',/求职|职场|大学|学生|毕业|本科|面试|实习|招聘|简历|就业|专业课/u]
];

function prose(html) {
  const out = [];
  function visit(node) {
    if (['pre','code','script','style','button','svg'].includes(node.tagName)) return;
    if (node.nodeName === '#text') out.push(node.value);
    if (node.tagName === 'img') out.push(node.attrs.find(a=>a.name==='alt')?.value || '');
    for (const child of node.childNodes || []) visit(child);
  }
  visit(parseFragment(html));
  return out.join(' ').replace(/https?:\/\/\S+/gi,' ');
}

const normalize = s => s.normalize('NFKC').toLowerCase();
function tokens(text) {
  const map = new Map();
  function add(t) { map.set(t, (map.get(t)||0)+1); }
  const s = normalize(text);
  for (const {segment:t,isWordLike} of words.segment(s)) {
    if (isWordLike && t.length>=2 && t.length<=28 && !stop.has(t) &&
      (/\p{L}/u.test(t) || (/^\d{3,4}$/.test(t) && !/^(19|20)\d\d$/.test(t)))) add(t);
  }
  // Adjacent Han characters recover place names and technical terms split by ICU.
  for (const [run] of s.matchAll(/\p{Script=Han}{2,}/gu)) {
    const chars = [...run];
    for (let i=1;i<chars.length;i++) {
      const pair = chars[i-1]+chars[i];
      if (!stop.has(pair) && !/[我你他的了是和有这那在就都还又个着到也上下一要把让没得很来给会从]/u.test(pair)) add('#'+pair);
    }
  }
  return map;
}

function series(title) {
  const m = normalize(title).match(/^(.{2,90}?)\s*[-·:|(【]?\s*(?:part\s*(\d{1,4})\b|第(\d{1,4})[篇章节集部期]|([上中下])(?:篇|集|部|[)】]))/u);
  if (!m) return null;
  const key = m[1].replace(/[\s\p{P}]+/gu,'');
  if (key.length<2) return null;
  return {key, part:m[4] ? '上中下'.indexOf(m[4])+1 : Number(m[2]||m[3])};
}

function features(post) {
  const tf = new Map();
  const body = prose(post.html);
  for (const [text,boost] of [[post.title,5],[post.summary,2.8],[body,1]]) {
    for (const [t,n] of tokens(text)) {
      const weight = boost * (1+Math.min(1.6,Math.log(n)));
      tf.set(t, (tf.get(t)||0) + weight);
    }
  }
  const tags = new Map();
  for (const [topic,pattern] of subjects) {
    const weight = pattern.test(post.title) ? 1 : pattern.test(post.summary) ? .82 : pattern.test(body) ? .32 : 0;
    if (weight) tags.set(topic,weight);
  }
  // Descriptive URL words are weak supporting evidence. Ignore IDs and boilerplate.
  const hints = new Set(post.slug.split('-').filter(t=>/^[a-z]{4,}$/.test(t) &&
    !/^(note|post|part|article|blog|test|page|entry|untitled|news|with|your|from|this|that|what|into|first|second|last|about|over|after|before)$/.test(t)));
  const headline = tokens(post.title);
  return {post, series:series(post.title), tf, tags, hints, headline};
}

function compare(a,b) {
  let dot = 0, best = 0, keyword = '', sharedTitle = false;
  for (const [t,w] of a.vector) {
    const product = w*(b.vector.get(t)||0);
    dot += product;
    if (product && a.headline.has(t) && b.headline.has(t)) sharedTitle=true;
    if (!t.startsWith('#') && product>best) {
      best = product;
      keyword = t;
    }
  }
  const same = a.post.category===b.post.category;
  const delta = a.series && a.series.key===b.series?.key ? b.series.part-a.series.part : 0;
  let topic = '', strength = 0, bonus = 0;
  for (const [tag,w] of a.tags) {
    const product = w*(b.tags.get(tag)||0);
    if (product>strength) { topic=tag;strength=product; }
    bonus += product;
  }
  const hints = [...a.hints].filter(t=>b.hints.has(t)).reduce((v,t)=>v+(t.length>=6?1:.52),0);
  const days = Math.abs(Date.parse(a.post.date)-Date.parse(b.post.date))/86400000;
  const context = (sharedTitle && dot>.025 ? .065 : 0) + Math.min(.13,hints*.09);
  const topical = dot + context + .12*strength + .036*Math.min(1,bonus-strength);
  const score = (delta<0 ? .75 : 1)*topical*(same ? 1 : strength>=.4 || dot>.16 ? .74 : .48)*(1+.12/(1+days));
  return {item:b.post, score, delta, same, keyword, topic, strength, dot};
}

// Use all published posts for document frequency. Suppress common background words.
export function recommend(posts) {
  const docs = posts.filter(p=>!p.draft).map(features);
  const df = new Map();
  for (const d of docs) {
    for (const t of d.tf.keys()) df.set(t, (df.get(t)||0)+1);
    for (const t of d.hints) df.set('@'+t,(df.get('@'+t)||0)+1);
  }
  for (const d of docs) {
    for (const t of d.hints) if (df.get('@'+t)>Math.max(4,docs.length*.09)) d.hints.delete(t);
    const terms = [];
    for (const [t,v] of d.tf) {
      const idf = 1 + Math.log((1+docs.length)/(1+df.get(t)));
      terms.push([t,v*idf*(t.startsWith('#') ? .56 : 1)]);
    }
    const top = terms.sort((a,b)=>b[1]-a[1]).slice(0,320);
    const len = Math.sqrt(top.reduce((s,[,v])=>s+v*v,0))||1;
    d.vector = new Map(top.map(([t,v])=>[t,v/len]));
    d.tf.clear();
  }
  const result = new Map();
  for (const a of docs) {
    const matches = docs.filter(b=>a.post.slug!==b.post.slug).map(b=>compare(a,b));
    const sort = (a,b)=>b.score-a.score||b.item.date.localeCompare(a.item.date)||a.item.slug.localeCompare(b.item.slug);
    const sequel = matches.filter(m=>m.delta>0).sort((a,b)=>a.delta-b.delta||sort(a,b))[0];
    const related = matches.filter(m=>m!==sequel && (m.delta || m.score>=.095 || (m.strength>=.31 && m.score>.043) || (m.same && m.dot>.07))).sort(sort);
    const floor = Math.min(.13,(related[0]?.score||0)*.34);
    const pool = related.filter(m=>m.delta || m.score>=floor);
    if (sequel) pool.unshift(sequel);
    if (!pool.length) {
      const sourceDate = Date.parse(a.post.date);
      const same = matches.filter(m=>m.same);
      const fallback = same.length ? same : matches;
      const score = x=>x.score + .08/(1+Math.abs(Date.parse(x.item.date)-sourceDate)/86400000);
      pool.push(...fallback.sort((a,b)=>score(b)-score(a)||sort(a,b)).slice(0,1));
    }
    // Only the public title, link and a short reason will be rendered.
    result.set(a.post.slug,pool.slice(0,6).map(m=>({
      item:m.item, score:m===sequel?2:m.score,
      reason:m===sequel?'系列续篇':m.delta<0?'系列前篇':m.delta?'同一系列':
        m.topic || (m.dot>.12 && m.keyword.length>=3 && !/^\d+$/.test(m.keyword) &&
          normalize(a.post.title).includes(m.keyword) && normalize(m.item.title).includes(m.keyword)
          ? m.keyword : m.item.category)
    })));
  }
  return result;
}
