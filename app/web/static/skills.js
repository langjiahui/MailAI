/* Skills are bound to the active mailbox. Imports are inspected before installation. */
(() => {
  const panel=document.getElementById('skill-library');
  if(!panel)return;
  const url='/api/assistant/skills';
  let owner, ticket=0, timer, busy=false, list=[], catalog=[], community=[], pending, current, history=[], selected;
  const valid=t=>t===ticket && owner && owner===activeMailAccount()?.id;
  const button=(action,label,value='',primary=false)=>`<button type="button" data-skill="${action}" data-value="${esc(value)}" class="${primary?'skill-primary':''}">${esc(label)}</button>`;
  const labels=()=>({instruction:mailaiText('通用指令技能'),workiq:mailaiText('小邮适配版'),project:mailaiText('项目进展跟踪'),collection:mailaiText('材料收集与催交'),weekly:mailaiText('工作周报'),
    cleanup:mailaiText('未读通知整理'),quotes:mailaiText('供应商报价对比'),native:mailaiText('本地专业包'),
    running:mailaiText('正在运行'),ready:mailaiText('已生成'),waiting:mailaiText('待补材料'),canceled:mailaiText('已取消'),failed:mailaiText('未完成'),
    activity:mailaiText('AI 正在逐条复核周报与走访记录'),management:mailaiText('AI 正在核对跨周进展与经营洞察'),
    verify:mailaiText('正在核对服务器收件时间'),local:mailaiText('正在整理本机原信'),analyze:mailaiText('正在分析材料并生成文件'),
    briefing:mailaiText('管理简报'),readiness:mailaiText('资料完整性'),response:mailaiText('反馈统计'),travel:mailaiText('出差核对'),
    focus:mailaiText('重点客户覆盖'),sources:mailaiText('取数依据')});
  const roles=()=>({bsms:mailaiText('BSMS 出差表'),roster:mailaiText('人员区域表'),focus:mailaiText('重点客户清单'),
    history:mailaiText('历史汇总'),review:mailaiText('抽样复核表')});
  function reset(){
    ++ticket; clearTimeout(timer); busy=false;
    panel.removeAttribute('aria-busy');
    panel.classList.remove('is-dragging');
    panel.replaceChildren();list=[];catalog=[];community=[];history=[];owner=current=selected=pending=null;
  }
  async function request(path='',data=null){
    const t=ticket;
    const opts={accountId:owner};
    if(data!==null)Object.assign(opts,{method:'POST',body:data instanceof Blob?data:JSON.stringify(data),
      headers:{'Content-Type':data instanceof Blob?'application/octet-stream':'application/json'}});
    const result=await api(url+path,opts);
    if(!valid(t))throw new DOMException('Stale','AbortError');
    return result;
  }
  async function run(fn){
    if(busy)return;
    const t=ticket;
    busy=true;panel.setAttribute('aria-busy','true');
    try{await fn(t);}
    catch(e){
      if(valid(t)){
        const node=panel.querySelector('[role=alert]');panel.scrollTop=0;
        if(node){
          const textNode=node.querySelector('.skill-alert-text')||node;
          textNode.textContent=mailaiSystemMessage(e.message);
          node.hidden=false;
        }
      }
    }finally{if(valid(t)){busy=false;panel.removeAttribute('aria-busy');}}
  }
  const paths={
    down:'M6 9l6 6 6-6',
    folder:'M3 19V5h7l2 3h9v11H3ZM12 16v-5m-2 2 2-2 2 2',
    instruction:'M5 21V3h10l4 4v14H5ZM14 3v5h5M9 12h6m-6 4h4',
    discover:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM16 8l-2.5 5.5L8 16l2.5-5.5L16 8Z',
    'daily-outlook-triage':'M3 13l4-9h10l4 9v7H3v-7Zm0 0h5l2 3h4l2-3h5M12 7v2m0 2v.1',
    'action-item-extractor':'M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9',
    'email-analytics':'M3 3v18h18M8 16V9m5 7V5m5 11v-4',
    native:'M3 18l6-7 4 3 8-10M15 4h6v6M5 21v-1m5 1v-5m5 5v-3m5 3v-8',
    project:'M3 8h17M7 2v4m9-4v4M9 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v4M22 17a5 5 0 1 1-10 0 5 5 0 1 1 10 0M17 14v3l2 1',
    weekly:'M16 21H5V3h14v9M8 8h8m-8 4h5m-1 8 1-4 6-6 3 3-6 6-4 1',
    quotes:'M12 3v17M7 21h10M3 7l9-2 9 2M5 7l-4 9a5 5 0 0 0 8 0L5 7m14 0-4 9a5 5 0 0 0 8 0l-4-9',
    collection:'M3 10V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2M2 14h12m-4-4 4 4-4 4',
    cleanup:'M12 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6M3 6l9 6 9-6m-7 12 3 3 5-6',
    plus:'M5 12h14M12 5v14',left:'M15 6l-6 6 6 6',
    arrow:'M6 18 18 6M6 6h12v12',mail:'M3 5h18v14H3zM3 6l9 7 9-7',
    more:'M5 12h.2m6.7 0h.2m6.7 0h.2',
    box:'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5'
  };
  const icon=k=>`<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[k]}"/></svg>`;
  const action=(key,html,value='',cls='')=>`<button type="button" data-skill="${key}" data-value="${esc(value)}" class="${cls}">${html}</button>`;
  const tile=s=>{
    const key=s.base==='workiq'?s.name:s.base;
    return `<span class="skill-tile skill-${esc(key)}">${icon(key)}</span>`;
  };
  const skillText=(s,key)=>s.base==='workiq'?mailaiText(s[key]):s[key];
  const curated=name=>catalog.find(s=>s.name===name)||community.find(s=>s.name===name);
  const hasUpdate=(s,source)=>s&&source&&s.base===source.base&&s.digest!==source.digest;
  const examples=s=>s.examples?.length?s.examples.map(t=>mailaiText(t)):s.base==='native'?[mailaiText('帮我生成上周的营销周报'),mailaiText('上周还有谁没交周报？')]:
    [mailaiTemplate`用「${s.title}」分析本周邮件`,mailaiTemplate`用「${s.title}」整理上周邮件`];
  const switchFor=s=>`<button type="button" role="switch" class="skill-switch" aria-checked="${s.enabled}" aria-label="${esc(skillText(s,'title'))}" data-skill="toggle" data-value="${esc(s.name)}"><span></span></button>`;
  const accountFoot=()=>`<div class="skill-scope">${icon('mail')}<span>${esc(activeMailAccount()?.user)}</span><small>${esc(mailaiText('仅当前邮箱'))}</small></div>`;
  const subtitle=s=>s.base==='native'?'v'+s.version+' · '+mailaiText('核对走访和出差，生成 Excel 和 PPT'):skillText(s,'description')||s.keyword||labels()[s.base];
  const canSchedule = s => s.base!=='workiq' && s.runtime?.model!=='none';
  const reviewChanged=s=>s.review_target && s.review_target!==s.review_candidate;
  const badges = s => {
    const c=s.compatibility;
    const local = c?.model==='none'||['workiq','native','cleanup'].includes(s.base);
    const analysis = s.supports_review
      ? (reviewChanged(s)?mailaiText('AI 模型待确认'):s.review_target?mailaiText('AI 深度分析已开启'):mailaiText('本地分析 · 可选 AI'))
      : c?.model==='optional'?mailaiText('本地分析 · 可选 AI')
      : c?.local_entry?mailaiText('本地脚本')
      : (local?mailaiText('免模型 · 本机'):mailaiText('需 AI 模型'));
    const list = [`<i class="skill-cap-tag ${local?'is-local':''}">${esc(analysis)}</i>`];
    if((c?.model==='required'&&['unconfigured','unverified'].includes(c.model_state))||c?.missing?.length||c?.uncertain?.length||c?.model_state==='unsupported'||(c?.network&&!s.allow_network))
      list.push(`<i class="skill-cap-tag">${esc(mailaiText('待检查'))}</i>`);
    if(c?.runtimes?.length&&s.scripts?.length)
      list.push(`<i class="skill-cap-tag">${esc(c.runtimes.join(' · '))}</i>`);
    if (s.scripts?.length) {
      list.push(`<i class="skill-cap-tag ${s.allow_scripts?'is-local':''}">${esc(s.allow_scripts?mailaiText('含脚本 · 已授权'):mailaiText('脚本需确认'))}</i>`);
    }
    if (canSchedule(s)) list.push(`<i class="skill-cap-tag">${esc(mailaiText('支持定时任务'))}</i>`);
    return `<span class="skill-cap-tags">${list.join('')}</span>`;
  };
  function row(s,i){
    const title=`${tile(s)}<span><b>${esc(skillText(s,'title'))}</b><small>${esc(subtitle(s))}</small>${badges(s)}${s.github?'<small data-remote></small>':''}</span>`;
    const update=hasUpdate(s,curated(s.name));
    const fileUpdate=update?mailaiText('从文件更新'):mailaiText('更新技能');
    return `<div class="skill-row">
      ${action('manage',title,s.name,'skill-info')}${switchFor(s)}
      <div class="skill-more">
        <button type="button" data-skill="menu" aria-expanded="false" aria-controls="skill-menu-${i}" aria-label="${esc(mailaiText('更多操作')+' · '+skillText(s,'title'))}">${icon('more')}</button>
        <div class="skill-menu" id="skill-menu-${i}" hidden>
          ${s.github?button('remote',mailaiText('检查 GitHub 更新'),s.name):''}
          ${update?button('curated-update',mailaiText('更新技能'),s.name):''}
          ${s.base==='workiq'?button('manage',mailaiText('技能详情'),s.name):button('update',fileUpdate,s.name)}
          ${['workiq','native'].includes(s.base)?'':button('update-folder',mailaiText('从文件夹更新'),s.name)}
          ${s.previous?button('restore',mailaiText('回退到上一版'),s.name):''}
          ${button('remove',mailaiText('卸载技能'),s.name)}
        </div>
      </div></div>`;
  }
  function shell(title,html,back='home'){
    clearTimeout(timer);
    const backLink=back?action(back,icon('left')+esc(back==='discover'?mailaiText('发现技能'):mailaiText('全部技能')),'','skill-back'):'';
    panel.innerHTML=`<div class="skill-body">${backLink}${title?`<h2>${esc(title)}</h2>`:''}
      <div class="skill-alert" role="alert" hidden><span class="skill-alert-icon" aria-hidden="true">${xiaoyouIcon('warning')}</span><span class="skill-alert-text"></span><button type="button" class="skill-alert-close" data-skill-alert-close aria-label="${esc(mailaiText('关闭'))}">${xiaoyouIcon('close')}</button></div>${html}${accountFoot()}</div>`;
    panel.scrollTop=0;
  }
  function caption(s,installed=false){
    return `<div class="skill-caption">${tile(s)}<div><h2>${esc(skillText(s,'title'))}</h2><small>${esc(labels()[s.base])} · v${esc(s.version)}</small></div>${installed?switchFor(s):''}</div>
      <p class="skill-desc">${esc(skillText(s,'description')||s.keyword||s.name)}</p>`;
  }
  function compatibility(s,fact){
    const c=s.compatibility;
    if(!c)return '';
    const model={local:mailaiText('不调用模型'),unconfigured:mailaiText('未配置模型'),unverified:mailaiText('模型待验证'),
      verified:mailaiText('模型已验证'),unsupported:mailaiText('当前模型不支持工具调用'),
      tools_confirmed:mailaiText('已验证工具调用'),tools_pending:mailaiText('模型已验证，工具调用需运行时确认')};
    const origin={pinned:mailaiText('已核验原版包'),verified_engine:mailaiText('执行文件与已核验版本一致'),signed:mailaiText('发布者签名已验证'),unsigned:mailaiText('未签名本地包（请核对来源后确认）')};
    const rows=[
      c.staged&&fact(mailaiText('复核流程'),mailaiText('走访记录 · 经营洞察')),
      s.provenance&&fact(mailaiText('来源校验'),origin[s.provenance]),
      c.runtimes.length&&fact(mailaiText('运行环境'),c.runtimes.join(' · ')),
      c.model!=='none'&&fact(mailaiText('模型状态'),model[c.model_state]),
      c.local_entry&&fact(mailaiText('本地入口'),s.runtime.entrypoint),
      c.network&&fact(mailaiText('联网要求'),s.allow_network?mailaiText('当前已放行联网。'):mailaiText('需要单独授权')),
      c.outputs.length&&fact(mailaiText('输出格式'),c.outputs.join(' · ').toUpperCase()),
      c.missing.length&&fact(mailaiText('缺少运行环境或依赖'),c.missing.join(', ')),
      c.uncertain.length&&fact(mailaiText('可能缺少的模块'),c.uncertain.join(', ')),
    ].filter(Boolean);
    return rows.length?`<div><h3>${esc(mailaiText('兼容性检查'))}</h3>${rows.join('')}</div>`:'';
  }
  function changes(info,old){
    const added=[],a=info.compatibility,b=old.compatibility;
    if(info.scripts?.length&&!old.scripts?.length)added.push(mailaiText('运行脚本'));
    if(a?.network&&!b?.network)added.push(mailaiText('允许脚本联网'));
    if(a?.model==='required'&&b?.model!=='required')added.push(mailaiText('需 AI 模型'));
    if(a?.tools&&!b?.tools)added.push(mailaiText('工具调用'));
    if(info.runtime?.input==='selected'&&old.runtime?.input!=='selected')added.push(mailaiText('读取所选邮件'));
    if(info.supports_review&&!old.supports_review)added.push(mailaiText('AI 深度分析'));
    const warning=added.length?mailaiTemplate`新增要求或权限：${added.join(' · ')}`:'';
    const reset=(info.scripts?.length||info.supports_review)?mailaiText('脚本、联网及 AI 复核授权不沿用。'):'';
    return [warning,reset].filter(Boolean).map(t=>`<br>${esc(t)}`).join('');
  }
  function details(s,installed=false,updating=false,restoring=false){
    const fact=(k,v)=>`<div class="skill-fact"><span>${esc(k)}</span><span>${esc(v)}</span></div>`;
    const general=s.base==='instruction';
    const native=s.base==='native',clean=s.base==='cleanup',local=s.base==='workiq';
    const example=installed&&s.enabled?`<h3>${esc(mailaiText('试着这样问'))}</h3>${examples(s).map((text,i)=>action('talk',esc(text)+icon('arrow'),i,'skill-example')).join('')}`:'';
    return `${caption(s,installed)}${local?`<div class="skill-origin"><a href="${esc(s.source)}" target="_blank" rel="noopener noreferrer">microsoft/work-iq ${icon('arrow')}</a><a href="/static/assets/workiq/LICENSE.txt" target="_blank" rel="noopener noreferrer">MIT</a></div>
      <small>${esc(mailaiText('仅使用本机收件箱，不连接 Outlook 日历或 Teams。'))}</small>`:s.community&&s.source?`<div class="skill-origin"><a href="${esc(s.source)}" target="_blank" rel="noopener noreferrer">anthropics/skills ${icon('arrow')}</a><span>${esc(s.license||'Apache-2.0')}</span></div>`:''}${example}
      <div class="skill-properties">
      ${s.github?fact('GitHub',s.github.url+' · /'+s.github.directory):''}
      ${s.github?.instructions_only?`<p class="skill-note">${esc(mailaiText('仅导入 SKILL.md，不包含脚本、依赖声明和配套资料'))}</p>`:''}
      ${compatibility(s,fact)}
      <div><h3>${esc(mailaiText('数据与权限'))}</h3>
      ${fact(mailaiText('读取范围'),s.compatibility?.local_entry&&s.compatibility.model==='none'?(s.runtime.input==='selected'?mailaiText('仅读取所选邮件'):mailaiText('仅本次问题')):general?mailaiText('当前范围的邮件与附件，按要求查询联系人、日程和待办'):local?skillText(s,'scope'):native?mailaiText('当前邮箱的原信和补充表格'):clean?mailaiText('当前邮箱的未读通知'):mailaiText('当前邮箱匹配的邮件节选'))}
      ${fact(mailaiText('处理方式'),s.supports_review?mailaiText('本地生成文件，可选 AI 复核'):s.compatibility?.model==='optional'?mailaiText('本地分析 · 可选 AI'):s.compatibility?.model==='none'||native||clean||local?mailaiText('本机处理，不调用模型'):mailaiText('使用已配置的 AI 模型'))}
      ${fact(mailaiText('邮件操作'),general?mailaiText('仅提出草稿和待办建议，不发送邮件'):clean?mailaiText('标为已读前需确认'):mailaiText('只读，不发送邮件'))}
      </div></div>
      ${s.supports_review?`<section class="skill-script-trust">
        <div class="skill-script-trust-head">
          <strong>${esc(mailaiText('对话中使用 AI 深度分析'))}</strong>
          ${installed?`<button type="button" role="switch" class="skill-switch" aria-label="${esc(mailaiText('对话中使用 AI 深度分析'))}" aria-checked="${Boolean(s.review_target)}" data-skill="toggle-review" data-value="${esc(s.name)}"><span></span></button>`:''}
        </div>
        <p>${esc(mailaiText('开启后，完整周报会将人员、客户、走访、出差及历史记录节选分批发送给当前模型，可能产生多次调用费用。仅生成 Excel 和定时任务仍在本机处理。'))}</p>
        ${installed?`<small>${esc(s.review_model||mailaiText('请先配置并验证模型'))}</small>`:''}
        ${reviewChanged(s)?`<p>${esc(mailaiText('请验证当前模型，并在营销周报技能详情中重新开启 AI 深度分析。'))}</p>`:''}
      </section>`:''}
      ${general && !s.scripts?.length?`<p class="skill-note">${esc(mailaiText('启用后，已配置的模型会根据技能描述自动匹配。仅在选用后读取指令和所需资料，不运行脚本。'))}</p>`:''}
      ${s.scripts?.length?`<section class="skill-script-trust">
        <div class="skill-script-trust-head">
          <strong>${esc(mailaiText('包含可执行脚本'))} · ${s.scripts.length}</strong>
          ${installed&&s.compatibility?.model!=='none'?`<button type="button" role="switch" class="skill-switch" aria-checked="${Boolean(s.allow_scripts)}" aria-label="${esc(mailaiText('允许运行技能自带脚本'))}" data-skill="toggle-scripts" data-value="${esc(s.name)}"><span></span></button>`:''}
        </div>
        <p>${esc(mailaiText('脚本在临时目录运行，小邮不传递邮箱密码或模型密钥。不同系统的文件和网络限制不同，请只运行可信脚本。'))}</p>
        <div class="skill-script-list">${s.scripts.map(p=>`<code>${esc(p)}</code>`).join('')}</div>
        ${installed
          ? `<div class="skill-script-trust-head skill-script-net-row">
              <span>${esc(mailaiText('允许脚本联网'))}</span>
              <button type="button" role="switch" class="skill-switch" aria-checked="${Boolean(s.allow_network)}" aria-label="${esc(mailaiText('允许脚本联网'))}" data-skill="toggle-network" data-value="${esc(s.name)}"><span></span></button>
            </div>
            <small>${esc(s.compatibility?.local_entry?mailaiText('本地入口每次运行前都会请求确认。'):s.allow_scripts?mailaiText('已授权：小邮可按技能说明运行上述脚本并输出下载文件。'):mailaiText('未授权：调用脚本时会在对话中弹出确认卡，由你逐次决定是否运行。'))} ${esc(s.allow_network?mailaiText('当前已放行联网。'):mailaiText('未授予联网权限。'))}</small>`
          : restoring||s.compatibility?.model==='none'?'':`<label class="skill-check"><input type="checkbox" data-skill-allow-scripts ${s.community&&!updating?'checked':''}> ${esc(mailaiText('我信任此技能来源，允许运行上述脚本'))}</label>`}
      </section>`:''}
      ${Object.keys(s.resources||{}).length?`<details><summary>${esc(mailaiText('配套资料'))} · ${Object.keys(s.resources).length}</summary>${Object.keys(s.resources).map(k=>`<small>${esc(k)}</small>`).join('')}</details>`:''}
      ${s.keyword?fact(mailaiText('邮件主题包含'),s.keyword):''}
      ${s.instructions?`<details ${installed?'':'open'}><summary>${esc(mailaiText('分析要求'))}</summary><pre>${esc(s.instructions)}</pre></details>`:''}
      ${native?`<p class="skill-desc">${esc(mailaiText('默认仅预览本机已同步邮件。核验会联网检查邮件编号、时间和大小，原信不齐时暂停。'))}</p>`:''}
      <details><summary>${esc(mailaiText('版本与文件信息'))}</summary><small>${esc(s.name)} · SHA-256 ${esc(s.digest)}</small></details>`;
  }
  function suggestions(){
    const renderRows=items=>items.map(s=>{
      const active=list.find(item=>item.name===s.name);
      const title=`${tile(s)}<span><b>${esc(skillText(s,'title'))}</b><small>${esc(subtitle(s))}</small></span>`;
      const state=active?.base!==s.base?mailaiText('名称已占用'):active.enabled?mailaiText('已安装'):mailaiText('已停用');
      return `<div class="skill-row">${action('inspect',title,s.name,'skill-info')}
        ${hasUpdate(active,s)?action('curated-update',esc(mailaiText('更新技能')),s.name,'skill-get'):
          active?action('manage',esc(state),s.name,'skill-installed'):action('get',esc(mailaiText('安装')),s.name,'skill-get')}</div>`;
    }).join('');
    const rows=renderRows(catalog,false);
    const commRows=renderRows(community);
    return `<div class="skill-catalog"><div class="skill-curated">
      <small>${esc(mailaiText('GitHub 精选 · Microsoft Work IQ'))}</small>
      <p>${esc(mailaiText('小邮适配版，仅在本机读取当前收件箱。点击安装后启用，不会自动运行。'))}</p>
      ${rows||`<p>${esc(mailaiText('暂时无法加载精选技能'))} ${button('refresh',mailaiText('重试'))}</p>`}</div>
      ${commRows?`<div class="skill-curated">
      <small>${esc(mailaiText('GitHub 精选 · 文档与图表技能（Anthropic Skills 开源适配）'))}</small>
      <p>${esc(mailaiText('内置隔离脚本运行能力，一键安装即可处理邮件附件并生成自定义 PDF、PPT、Excel 与可视化图表。'))}</p>
      ${commRows}</div>`:''}</div>`;
  }
  function discover(){
    current=null;
    shell(mailaiText('发现技能'),suggestions());
  }
  function inspect(s){
    if(!s)return;
    const active=list.find(item=>item.name===s.name);
    if(hasUpdate(active,s))return confirmInstall(s,active,{source:s},'discover');
    if(active?.base===s.base)return manage(active,'discover');
    shell('',`${details(s)}<h3>${esc(mailaiText('试着这样问'))}</h3>
      ${examples(s).map(t=>`<p class="skill-sample">${esc(t)}</p>`).join('')}
      <footer>${active?esc(mailaiText('名称已占用')):button('get',mailaiText('安装并启用'),s.name,true)}</footer>`,'discover');
  }
  function library(){
    const add=`<div class="skill-import skill-more">
      <button class="skill-primary" type="button" data-skill="import-menu" aria-expanded="false" aria-controls="skill-import-options">
        ${icon('plus')}${esc(mailaiText('导入技能'))}${icon('down')}
      </button>
      <div class="skill-menu" id="skill-import-options" hidden>
        ${action('zip',icon('folder')+esc(mailaiText('直接导入 ZIP')))}
        ${action('import',icon('instruction')+esc(mailaiText('从文件导入')))}
        ${action('github',icon('discover')+esc(mailaiText('从 GitHub 导入')))}
        ${action('folder',icon('folder')+esc(mailaiText('从文件夹导入')))}
      </div>
    </div>`;
    const explore=action('discover',icon('discover')+esc(mailaiText('发现技能')),'','skill-explore');
    shell('',list.length
      ? `<div class="skill-tools"><h2>${esc(mailaiText('我的技能'))}</h2>${explore}${add}</div><div class="skill-list">${list.map(row).join('')}</div>`
      : `<div class="skill-tools skill-empty"><h2>${esc(mailaiText('发现技能'))}</h2>${add}</div>${suggestions()}`,false);
    panel.querySelector('[data-skill=import]').title=mailaiText('选择或拖入 SKILL.md、JSON 或 ZIP。ZIP 最大 24 MB，单个技能最大 8 MB。');
  }
  async function checkSources(items){
    for(const s of items){
      if(items!==list)return;
      if(!s.github?.auto)continue;
      const label=Array.from(panel.querySelectorAll('[data-skill=manage]')).find(b=>b.dataset.value===s.name)?.querySelector('[data-remote]');
      if(!label)return;
      label.textContent=mailaiText('正在检查更新…');
      try{
        const info=await request('/github',s.github);
        label.textContent=info.name!==s.name?mailaiText('技能标识已变化'):info.digest===s.digest?
          mailaiText('已是最新内容'):mailaiText('有新内容，点击查看')+' · v'+info.version;
      }catch{label.textContent=mailaiText('检查失败，可手动重试');}
    }
  }
  function zipQuery(payload){
    return 'directory='+encodeURIComponent(payload.directory)+'&instructions_only='+Boolean(payload.instructionsOnly);
  }
  async function inspectSource(payload,target){
    const status=document.createElement('p');
    status.className='skill-note';
    status.setAttribute('role','status');
    status.textContent=mailaiText('正在读取技能包…');
    panel.querySelector('.skill-body').prepend(status);
    const info=await (payload.github?request('/github',payload.github):
      request('/import?'+zipQuery(payload),payload.file)).finally(()=>status.remove());
    if(info.choices)return chooseDirectory(info.choices,payload,target);
    if(target&&info.name!==target.name)throw Error(mailaiText('技能标识已变化'));
    const old=list.find(s=>s.name===info.name);
    if(old?.digest===info.digest)throw Error(mailaiText('已是最新内容'));
    confirmInstall(info,old,info.github?{github:info.github}:payload);
  }
  function chooseDirectory(choices,payload,target){
    pending={choices,payload,target};
    const option=payload.file?`<label class="skill-check"><input type="checkbox" data-doc-only>${esc(mailaiText('仅导入 SKILL.md，不包含脚本、依赖声明和配套资料'))}</label>`:'';
    shell(mailaiText('选择技能目录'),`${option}<div class="skill-list">${choices.map((path,i)=>button('directory',path||'/',i)).join('')}</div>`);
  }
  async function home(){
    const t=ticket;
    const [installed,featured,comm]=await Promise.all([request(),request('/catalog').catch(()=>[]),request('/community').catch(()=>[])]);
    if(!valid(t))throw new DOMException('Stale','AbortError');
    list=installed;catalog=featured;community=comm;
    current=pending=selected=null;
    history=[];
    library();
    void checkSources(list);
  }
  function manage(s,back='home'){
    current=s;
    const footerActions = [
      s.github ? button('auto',s.github.auto?mailaiText('关闭自动检查'):mailaiText('开启自动检查'),s.name) : '',
      s.github ? button('remote',mailaiText('检查 GitHub 更新'),s.name) : '',
      s.enabled && canSchedule(s) ? button('watch', mailaiText('创建持续 / 定时任务'), s.name, true) : '',
      s.base==='native' ? button('records', mailaiText('使用记录')) : '',
    ].filter(Boolean).join('');
    shell('',`${details(s,true)}
      ${footerActions ? `<footer>${footerActions}</footer>` : ''}
      ${s.base==='workiq'?'':`<small>${esc(mailaiText('停用会中止运行并暂停关联任务。重新启用后，需手动恢复任务。'))}</small>`}`,back);
  }
  async function toggle(s,confirmed=false){
    if(s.enabled&&!confirmed&&s.base!=='workiq'){
      const t=ticket;
      const active=s.base==='native'
        ? (await request('/runs?name='+encodeURIComponent(s.name))).some(r=>r.state==='running')
        : (await api('/api/assistant/tasks',{accountId:owner})).some(task=>task.state==='active'&&task.spec.recipe===s.name);
      if(!valid(t))return;
      if(active){
        shell(s.title,`<p class="skill-note">${esc(mailaiText('停用会中止运行并暂停关联任务。重新启用后，需手动恢复任务。'))}</p>
          <footer>${button('home',mailaiText('取消'))}${button('pauseLinked',mailaiText('确认停用'),s.name,true)}</footer>`);
        return;
      }
    }
    await request('/manage/'+encodeURIComponent(s.name),{digest:s.digest,action:s.enabled?'disable':'enable'});
    s.enabled=!s.enabled;
    const scroll=panel.scrollTop;
    if(confirmed){current=null;library();}
    else if(current===s)manage(s,panel.querySelector('.skill-back')?.dataset.skill);
    else panel.querySelectorAll('[data-skill=toggle]').forEach(b=>{
      if(b.dataset.value===s.name)b.setAttribute('aria-checked',String(s.enabled));
    });
    panel.scrollTop=scroll;
    if(!s.enabled)window.mailaiSkillPicker?.disabled(s.name);
    window.reloadSecretaryWatches?.();
  }
  async function encodeFile(file){
    const bytes=new Uint8Array(await file.arrayBuffer());
    let binary='';
    for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    return btoa(binary);
  }
  async function preview(files,target,folder=false){
    const t=ticket;
    if(!files.length)return;
    if(!folder&&files.length!==1)throw Error(mailaiText('请一次导入一个技能文件'));
    const entries=Array.from(files).filter(f=>!folder||f.name!=='.DS_Store');
    const zip=!folder&&/\.zip$/i.test(files[0].name);
    if(entries.reduce((sum,f)=>sum+f.size,0)>(zip?24:8)*1024*1024)
      throw Error(zip?mailaiText('ZIP 文件不能超过 24 MB'):mailaiText('技能包不能超过 8 MB'));
    if(entries.length>160)throw Error(mailaiText('技能包格式无效，请检查名称、版本及文件内容'));
    const file=folder?await Promise.all(entries.sort((a,b)=>a.webkitRelativePath<b.webkitRelativePath?-1:1).map(async f=>({
      path:f.webkitRelativePath.split('/').slice(1).join('/'),content:await encodeFile(f)
    }))):files[0];
    if(!valid(t))return;
    const info=await request(folder?'/import?folder=true':'/import',file);
    if(info.choices)return chooseDirectory(info.choices,{file},target);
    if(target&&target.name!==info.name)throw Error(mailaiText('文件中的技能标识不匹配，请选择同一技能的新版本'));
    const old=list.find(s=>s.name===info.name);
    if(old?.digest===info.digest)throw Error(mailaiText('已经安装相同内容的技能'));
    confirmInstall(info,old,{file,folder});
  }
  function confirmInstall(info,old,payload,back='home'){
    pending={...payload,info,previous:old?.digest||''};
    const blocked=Boolean(old&&!payload.restore&&info.compatibility?.missing.length);
    shell(payload.restore?mailaiText('回退到上一版'):old?mailaiText('更新技能'):mailaiText('确认导入'),`${details(info,false,Boolean(old),payload.restore)}
      ${old?`<p class="skill-note">${esc(skillText(old,'title'))} · v${esc(old.version)} → v${esc(info.version)}<br>${esc(mailaiText('更新会保留启用状态，停止当前分析并暂停关联任务。'))}${changes(info,old)}</p>`:''}
      ${payload.instructionsOnly?`<p class="skill-note">${esc(mailaiText('仅导入 SKILL.md，不包含脚本、依赖声明和配套资料'))}</p>`:''}
      ${payload.github?`<label class="skill-note"><input type="checkbox" data-auto ${payload.github.auto?'checked':''}> ${esc(mailaiText('打开技能库时自动访问 GitHub 检查更新，安装前仍需确认'))}</label>`:''}
      ${blocked?`<p class="skill-note">${esc(mailaiText('依赖不完整，已保留原版。请补齐后重新导入。'))}</p>`:''}
      <footer>${button(back,mailaiText('取消'))}${blocked?'':button('install',payload.restore?mailaiText('确认回退'):old?mailaiText('确认更新'):mailaiText('导入并启用'),'',true)}</footer>`,back);
  }
  async function runs(id='',showAll=false){
    history=await request('/runs?name='+encodeURIComponent(current.name));
    if(!showAll&&(id||history[0]?.state==='running'&&current.enabled)){
      const row=history.find(x=>x.id===id)||history[0];
      if(row)return receipt(row);
    }
    shell(current.title,`<h3>${esc(mailaiText('使用记录'))}</h3>
      <small>${esc(mailaiText('保留最近 10 条未固定的记录。固定后，记录、补充材料和生成文件将保留至手动删除或卸载技能。'))}</small>
      ${history.map((r,i)=>`<article><div><b>${esc(r.options.week)} · ${esc(labels()[r.state])}${r.pinned?' · '+esc(mailaiText('已固定')):''}</b><small>${esc(r.created.replace('T',' '))} · ${esc(r.options.verify?mailaiText('服务器核验'):mailaiText('本机预览'))} · ${esc(r.options.ai_review?mailaiText('AI 深度分析'):mailaiText('本地分析'))}</small></div>${button('detail',mailaiText('查看'),i)}</article>`).join('')||`<p>${esc(mailaiText('暂无运行记录'))}</p>`}`);
  }
  function reviewSummary(row){
    if(!row.options.ai_review)return '';
    const r=row.result,p=r.review_progress;
    let note=mailaiText('AI 深度分析');
    if(p)note+=' · '+mailaiTemplate`已复核 ${p.checked} / ${p.total}，剩余 ${p.remaining}，待人工复核 ${p.manual}，复用 ${p.reused}`;
    if(p?.quick!=null&&p.deep!=null)note+=' · '+mailaiTemplate`快核 ${p.quick}，深核 ${p.deep}`;
    if(row.state==='ready'){
      if(!r.review_calls)note=mailaiText('没有待复核记录，本次未调用模型。');
      else note+=' · '+(r.management_reviewed?mailaiText('已生成经营洞察'):mailaiText('缺少可靠依据，未生成经营洞察'));
    }else if(row.state==='waiting')note=mailaiText('待补齐材料后再进行 AI 复核。');
    return `<p class="skill-note">${esc(note)}</p>`;
  }
  function summary(row,topic=''){
    const r=row.result, running=row.state==='running', info=labels();
    return `<section class="skill-result">
      <b>${esc(row.options.week)} · ${esc(info[row.state])}</b>
      <small>${esc(row.created.replace('T',' '))} · ${esc(row.options.verify?mailaiText('服务器核验'):mailaiText('本机预览'))} ${r.revision?' · '+esc(r.revision):''}</small>
      ${running?`<progress></progress><p role="status">${esc(info[r.stage]||info.running)}</p>`:''}
      ${reviewSummary(row)}
      ${r.scanned?`<p>${esc(mailaiText('已检查原信'))} ${r.scanned} · ${esc(mailaiText('相关邮件'))} ${r.matched||0} · ${esc(mailaiText('跳过'))} ${r.skipped||0}</p>`:''}
      ${!row.options.verify?`<p class="skill-note">${esc(mailaiText('未核验服务器，按本机邮件日期统计。请勿据此认定未提交或直接催交。'))}</p>`:''}
      <p>${esc(mailaiSystemMessage(r.message||''))}</p>
      ${row.state==='ready'?button(row.pinned?'unpin':'pin',row.pinned?mailaiText('取消固定'):mailaiText('固定结果')):''}
      ${row.outputs.map(file=>button('download',mailaiText('下载')+' '+file.role.toUpperCase(),file.role,true)).join(' ')}
      ${Object.entries(r.notes||{}).map(([k,text])=>`<details ${topic===k?'open':''}><summary>${esc(info[k])}</summary><pre>${esc(text)}</pre></details>`).join('')}
      ${r.sources?.length?`<details><summary>${esc(mailaiText('核对原信'))} · ${r.sources.length}</summary>
      ${r.sources.map(s=>button('source',s.name+' · '+s.count,s.email_id)).join(' ')}</details>`:''}
      </section>`;
  }
  function inputs(opts){
    return `<div class="skill-grid">${Object.entries(roles()).map(([key,label])=>`<div><label>${esc(label)}<input name="${key}" type="file" accept=".xlsx,.xls"></label>
        ${opts.uploads?.[key]?`<label class="skill-check"><input type="checkbox" name="keep_${key}" checked>${esc(mailaiText('沿用'))} ${esc(opts.uploads[key])}</label>`:''}</div>`).join('')}</div>
      <div class="skill-grid"><label>${esc(mailaiText('出差表开始日期'))}<input type="date" name="bsms_from" value="${esc(opts.bsms_from||'')}"></label>
      <label>${esc(mailaiText('出差表结束日期'))}<input type="date" name="bsms_to" value="${esc(opts.bsms_to||'')}"></label></div>`;
  }
  async function uploads(fields,active){
      const files={};
      let total=0;
      for(const role of Object.keys(roles())){
        const file=fields[role].files[0];
        if(file){
          if(file.size>12*1024*1024)throw Error(mailaiText('请使用不超过 12 MB 的 XLS 或 XLSX 文件'));
          total+=file.size;
          if(total>24*1024*1024)throw Error(mailaiText('补充材料合计不能超过 24 MB'));
          files[role]={name:file.name,content:await encodeFile(file)};
          if(!active())return;
        }else if(fields['keep_'+role]&&!fields['keep_'+role].checked)files[role]=null;
      }
      return files;
  }
  function receipt(row){
    selected=row;
    const running=row.state==='running';
    shell(current.title,`${summary(row)}<footer>${button('records',mailaiText('运行记录'))}
      ${running?button('cancel',mailaiText('停止运行')):button('forget',mailaiText('删除记录'))}
</footer>`);
    if(running)timer=setTimeout(()=>run(()=>runs(row.id)),1600);
  }
  function saveOutput(button,accountId,active,source,key,ext,name){
    const path=source==='outputs'?url+'/outputs/'+encodeURIComponent(key):url+'/'+source+'/'+key+'/'+ext;
    return saveMailaiExport({button,accountId,active,name,path,
      nativeSave:bridge=>bridge.save_skill_output(accountId,source,key,ext)});
  }
  panel.addEventListener('click',event=>{
    if(event.target.closest('[data-skill-alert-close]')){
      const a=panel.querySelector('[role=alert]');
      if(a){a.hidden=true;const tx=a.querySelector('.skill-alert-text');if(tx)tx.textContent='';}
      return;
    }
    const el=event.target.closest('[data-skill]');
    if(!el||!valid(ticket))return;
    const {skill:a,value:v}=el.dataset;
    if(a==='menu'||a==='import-menu'){
      const menu=el.nextElementSibling,opening=menu.hidden;
      hideMenu();
      if(opening){
        el.focus({preventScroll:true});
        menu.hidden=false;
        el.setAttribute('aria-expanded','true');
        for(const item of menu.querySelectorAll('button')){
          if(!item.querySelector('svg'))item.prepend(mailaiMenuIcon(item.dataset.skill));
        }
        if(menu.showPopover){
          menu.popover='manual';menu.classList.add('mailai-action-popup');
          menu.showPopover();placeMailaiPopup(menu,el);
        }else{
          const bottom=panel.getBoundingClientRect().bottom;
          menu.classList.toggle('above',el.getBoundingClientRect().bottom+menu.offsetHeight+6>bottom);
        }
      }
      return;
    }
    hideMenu();
    if(['zip','import','folder','update','update-folder'].includes(a)){
      const file=document.createElement('input'),t=ticket;
      const target=v?list.find(s=>s.name===v):null;
      const folder=a==='folder'||a==='update-folder';
      file.type='file';if(folder)file.webkitdirectory=true;else file.accept=a==='zip'?'.zip':'.zip,.json,.md';
      file.onchange=()=>{if(valid(t))run(()=>preview(file.files,target,folder));};
      file.click();return;
    }
    run(async t=>{
      if(a==='github'){
        shell(mailaiText('从 GitHub 导入'),`<label class="skill-github">${esc(mailaiText('公开仓库、技能目录或 SKILL.md 链接'))}
          <input type="url" maxlength="1024" placeholder="https://github.com/owner/repo/tree/main/skills/example"></label>
          <label class="skill-check"><input type="checkbox" data-doc-only>${esc(mailaiText('仅导入 SKILL.md，不包含脚本、依赖声明和配套资料'))}</label>
          <footer>${button('fetch',mailaiText('读取并预览'),'',true)}</footer>`);
        return panel.querySelector('input').focus();
      }
      if(a==='fetch')return inspectSource({github:{url:panel.querySelector('[type=url]').value.trim(),instructions_only:panel.querySelector('[data-doc-only]').checked}});
      if(a==='auto'){
        const s=list.find(item=>item.name===v);
        await request('/manage/'+encodeURIComponent(v),{action:s.github.auto?'stop_check':'auto_check',digest:s.digest});
        s.github.auto=!s.github.auto;
        return manage(s);
      }
      if(a==='remote'){
        const s=list.find(item=>item.name===v);
        return inspectSource({github:{...s.github,refresh:true}},s);
      }
      if(a==='directory'){
        const {choices,payload,target}=pending,directory=choices[Number(v)];
        return inspectSource(payload.github?{github:{...payload.github,directory}}:{...payload,directory,instructionsOnly:panel.querySelector('[data-doc-only]').checked},target);
      }
      if(a==='home')return home();
      if(a==='refresh'){await home();if(list.length)discover();return;}
      if(a==='discover')return list.length?discover():library();
      if(a==='inspect')return inspect(curated(v));
      if(a==='curated-update'){
        const source=curated(v),old=list.find(s=>s.name===v);
        if(hasUpdate(old,source))return confirmInstall(source,old,{source},el.closest('.skill-curated')?'discover':'home');
      }
      if(a==='get'){
        const commSource=community.find(s=>s.name===v);
        const source=commSource||catalog.find(s=>s.name===v);
        if(!source)return;
        const allowBox=panel.querySelector('[data-skill-allow-scripts]');
        const installed=commSource
          ? await request('/community/'+encodeURIComponent(v),{digest:source.digest,allow_scripts:allowBox?Boolean(allowBox.checked):true})
          : await request('/catalog/'+encodeURIComponent(v),{digest:source.digest});
        list.unshift(installed);
        window.reloadSecretaryWatches?.();
        manage(installed,'discover');
        const note=document.createElement('p');
        note.className='skill-notice';note.setAttribute('role','status');
        note.textContent=mailaiText('已安装并启用，点击示例可带入对话。');
        panel.querySelector('.skill-caption').before(note);
        return;
      }
      if(a==='talk')return window.mailaiSkillPicker.select(current,examples(current)[Number(v)]);
      if(a==='watch'){
        const s=current;
        if(!s)return;
        return window.mailaiWatches?.open('new',{instruction_only:s.base==='instruction',skill:['native','instruction'].includes(s.base)?'weekly':s.base,keyword:s.keyword||'',recipe:s.name,recipe_digest:s.digest,recipe_title:s.title});
      }
      if(a==='manage')return manage(list.find(s=>s.name===v),el.closest('.skill-curated')?'discover':'home');
      if(a==='toggle'||a==='pauseLinked')return toggle(list.find(s=>s.name===v),a==='pauseLinked');
      if(a==='toggle-review'){
        const s=list.find(item=>item.name===v);
        if(!s?.supports_review)return;
        await request('/manage/'+encodeURIComponent(s.name),{digest:s.digest,review_candidate:s.review_candidate,action:s.review_target?'revoke_review':'allow_review'});
        list=await request();
        const updated=list.find(item=>item.name===v);
        if(!updated)return home();
        manage(updated,panel.querySelector('.skill-back')?.dataset.skill||'home');
        panel.querySelector('[data-skill=toggle-review]')?.focus();
        return;
      }
      if(a==='toggle-scripts'){
        const s=list.find(item=>item.name===v);
        if(!s)return;
        const next=!s.allow_scripts;
        await request('/manage/'+encodeURIComponent(s.name),{digest:s.digest,action:next?'allow_scripts':'revoke_scripts'});
        s.allow_scripts=next;
        return manage(s,panel.querySelector('.skill-back')?.dataset.skill||'home');
      }
      if(a==='toggle-network'){
        const s=list.find(item=>item.name===v);
        if(!s)return;
        const next=!s.allow_network;
        await request('/manage/'+encodeURIComponent(s.name),{digest:s.digest,action:next?'allow_network':'revoke_network'});
        s.allow_network=next;
        return manage(s,panel.querySelector('.skill-back')?.dataset.skill||'home');
      }
      if(a==='restore'){
        const old=list.find(s=>s.name===v);
        if(!old?.previous)return;
        const info=await request('/restore/'+encodeURIComponent(v),{digest:old.previous.digest,previous:old.digest});
        return confirmInstall(info,old,{restore:true});
      }
      if(a==='install'){
        const {source,info,previous,folder,file}=pending;
        const allow=Boolean(panel.querySelector('[data-skill-allow-scripts]')?.checked);
        if(pending.github){
          await request('/github',{...pending.github,digest:info.digest,previous,allow_scripts:allow,
            auto:panel.querySelector('[data-auto]').checked});
        }else if(pending.restore){
          await request('/restore/'+encodeURIComponent(info.name)+'?preview=false',{digest:info.digest,previous});
        }else if(source){
          await request((source.community?'/community/':'/catalog/')+encodeURIComponent(info.name),
            {digest:info.digest,previous,allow_scripts:allow});
        }else{
          await request('/import?digest='+info.digest+'&previous='+previous+(pending.directory!=null?'&'+zipQuery(pending):'')+(folder?'&folder=true':'')+(allow?'&allow_scripts=true':''),file);
        }
        window.mailaiSkillPicker?.disabled(pending.info.name);
        window.reloadSecretaryWatches?.();return home();
      }
      if(a==='remove'||a==='forget'){
        const remove=a==='remove';
        if(remove)current=list.find(s=>s.name===v);
        shell(remove?mailaiText('卸载技能'):mailaiText('删除记录'),
          `${remove?caption(current):''}<p>${esc(remove?mailaiText('卸载会删除使用记录、生成文件和补充材料。关联任务将暂停，历史对话会保留。'):mailaiText('将删除此记录、上传材料和生成文件。'))}</p>
          <footer>${button('home',mailaiText('取消'))}${button('confirm',remove?mailaiText('确认卸载'):mailaiText('确认删除'),a,true)}</footer>`);
        return;
      }
      if(a==='confirm'&&v==='forget'||a==='cancel'){
        await request('/runs/'+selected.id+'/'+(a==='cancel'?'cancel':'remove'),{});return runs();
      }
      if(a==='confirm'&&v==='remove'){
        await request('/manage/'+encodeURIComponent(current.name),{digest:current.digest,action:'remove'});
        window.mailaiSkillPicker?.disabled(current.name);
        window.reloadSecretaryWatches?.();return home();
      }
      if(a==='pin'||a==='unpin'){
        await request('/runs/'+selected.id+'/'+a,{});
        return runs(selected.id);
      }
      if(a==='records')return runs('',true);
      if(a==='detail')return receipt(history[Number(v)]);
      if(a==='source'){window.showSecretaryChat();return goToAssistantEmail(Number(v));}
      if(a==='download')await download(el,selected,v,owner,()=>valid(t));
    });
  });
  function hideMenu(){
    const trigger=panel.querySelector('.skill-more > [aria-expanded=true]');
    if(trigger){
      const menu=trigger.nextElementSibling;
      if(menu.showPopover&&menu.matches(':popover-open'))menu.hidePopover();
      menu.hidden=true;
      trigger.setAttribute('aria-expanded','false');
    }
    return trigger;
  }
  document.addEventListener('pointerdown',e=>{
    if(!panel.classList.contains('hidden')&&!e.target.closest?.('.skill-more'))hideMenu();
  });
  panel.addEventListener('focusout',e=>{
    const more=e.target.closest('.skill-more');
    if(more&&e.relatedTarget&&!more.contains(e.relatedTarget))hideMenu();
  });
  function positionOpenMenu(event){
    if(event.target.closest?.('.skill-menu'))return;
    const trigger=panel.querySelector('.skill-more > [aria-expanded=true]');
    if(!trigger)return;
    const anchor=trigger.getBoundingClientRect(),bounds=panel.getBoundingClientRect();
    if(!anchor.width||anchor.bottom<=bounds.top||anchor.top>=bounds.bottom){hideMenu();return;}
    const menu=trigger.nextElementSibling;
    if(menu.showPopover&&menu.matches(':popover-open'))placeMailaiPopup(menu,trigger);
  }
  window.addEventListener('resize',positionOpenMenu);
  panel.addEventListener('scroll',positionOpenMenu,true);
  panel.addEventListener('keydown',e=>{
    if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
      const items=[...(e.target.closest('.skill-more')?.querySelectorAll('.skill-menu:not([hidden]) button:enabled')||[])];
      if(!items.length)return;
      const i=items.indexOf(e.target);
      e.preventDefault();e.stopPropagation();
      items[e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowUp'?(i<=0?items.length-1:i-1):(i+1)%items.length].focus();
      return;
    }
    if(e.key!=='Escape')return;
    const trigger=hideMenu();
    if(trigger){e.stopPropagation();trigger.focus();}
  });
  for(const name of ['dragover','drop']){
    panel.addEventListener(name,e=>{
      if(!e.dataTransfer?.types.includes('Files'))return;
      e.preventDefault();e.stopPropagation();
      if(!valid(ticket)||!panel.querySelector('[data-skill=import]'))return;
      if(name==='dragover')panel.classList.add('is-dragging');
      else{
        panel.classList.remove('is-dragging');
        hideMenu();
        run(()=>preview(e.dataTransfer.files));
      }
    });
  }
  panel.addEventListener('dragleave',e=>{if(!panel.contains(e.relatedTarget))panel.classList.remove('is-dragging');});
  function show(destination){
    reset();owner=activeMailAccount()?.id;
    if(!owner){panel.textContent=mailaiText('请先选择邮箱账号');return;}
    shell('', '',false);
    run(async()=>{
      await home();
      if(destination==='discover'&&list.length)discover();
    });
  }
  function open(destination){
    openAssistant();
    window.showSecretarySkills(destination);
  }
  function renderChat(bubble,art){
    const accountId=activeMailAccount()?.id,conversation=assistantConversationId;
    const card=document.createElement('section');
    card.className='assistant-harness-card skill-chat';
    if(art.kind==='skill_report')card.dataset.outcomeKey='report-'+art.message_id;
    if(art.kind==='skill_chat'&&art.run_id)card.dataset.outcomeKey='weekly-'+art.run_id;
    bubble.append(card);
    const alive=()=>card.isConnected&&accountId===activeMailAccount()?.id&&conversation===assistantConversationId;
    const follow=q=>{if(alive()&&!assistantController)askAssistant(q);};
    const invoke=(text,q)=>{
      const b=document.createElement('button');
      b.type='button';b.textContent=text;b.onclick=()=>follow(q);card.append(b);
    };
    if(art.kind==='script_approval'){
      const fmtSize=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
      const cmdLine=[art.script,...(art.args||[])].join(' ');
      card.classList.add('skill-approval-card');
      card.innerHTML=`<div class="skill-approval-head">
          <strong>${esc(mailaiText('请求运行技能脚本'))} · ${esc(art.skill||art.name||'')}</strong>
          <span class="skill-approval-tag">${esc(art.allow_network?mailaiText('允许联网'):mailaiText('未授权联网'))}</span>
        </div>
        <code class="skill-approval-cmd">${esc(cmdLine)}</code>
        <small>${art.email_count&&art.include_attachments===false?esc(mailaiTemplate`仅导出 ${art.email_count} 封邮件正文，不含附件`):art.email_count?esc(mailaiTemplate`将向隔离目录导出 ${art.email_count} 封邮件及附件副本`):esc(mailaiText('在隔离临时目录运行，不包含邮箱密码或主数据库'))}</small>
        <div class="skill-approval-actions">
          <button type="button" class="skill-primary" data-approve="once">${esc(mailaiText('允许本次运行'))}</button>
          ${art.local?'':`<button type="button" data-approve="always">${esc(mailaiText('始终允许此技能'))}</button>`}
          <button type="button" data-approve="deny">${esc(mailaiText('拒绝'))}</button>
        </div>
        <pre class="skill-live-log" hidden></pre>
        <div class="skill-file-list" hidden></div>`;
      const actions=card.querySelector('.skill-approval-actions');
      const logBox=card.querySelector('.skill-live-log');
      const fileBox=card.querySelector('.skill-file-list');
      const showOutputs=outputs=>{
        if(!outputs?.length)return;
        fileBox.hidden=false;
        for(const f of outputs){
          const b=document.createElement('button');b.type='button';b.className='skill-file-btn';
          b.innerHTML=`<span>${esc(f.filename)}</span><small>${esc(fmtSize(f.size||0))}</small>`;
          const ext=(f.filename.split('.').pop()||'bin').toLowerCase();
          b.onclick=()=>saveOutput(b,accountId,alive,'outputs',f.id,ext,f.filename);
          fileBox.append(b);
        }
      };
      if(art.approval_state&&art.approval_state!=='pending'){
        const status=document.createElement('span');
        status.className='skill-approval-status';
        status.textContent=({denied:mailaiText('已拒绝运行'),done:mailaiText('已运行完成'),
          failed:mailaiText('运行失败'),approved:mailaiT('runs.scriptUnknown')})[art.approval_state]||mailaiText('确认请求不存在或已过期');
        actions.replaceChildren(status);
        showOutputs(art.outputs);
        return;
      }
      const runApprove=async always=>{
        if(!alive())return;
        actions.querySelectorAll('button').forEach(b=>b.disabled=true);
        globalThis.turnAction?.(card,'executing');
        logBox.hidden=false;
        logBox.textContent=mailaiText('正在隔离目录运行脚本…');
        try{
          const resp=await fetch(url+'/approvals/'+encodeURIComponent(art.id)+'/approve',{
            method:'POST',headers:{'Content-Type':'application/json','X-MailAI-Account':accountId},body:JSON.stringify({always})
          });
          if(!resp.ok||!resp.body){
            const err=await resp.json().catch(()=>({}));
            throw Error(err.detail||mailaiText('运行失败'));
          }
          const reader=resp.body.getReader(),dec=new TextDecoder();
          let buf='',finalRes=null;
          while(true){
            const {value,done}=await reader.read();
            if(done)break;
            buf+=dec.decode(value,{stream:true});
            const lines=buf.split('\n');buf=lines.pop()||'';
            for(const line of lines){
              if(!line.trim())continue;
              const ev=JSON.parse(line);
              if(ev.type==='log'){logBox.textContent=ev.log||logBox.textContent;}
              else if(ev.type==='done'){finalRes=ev.result;}
              else if(ev.type==='error'){throw Error(ev.detail||mailaiText('运行失败'));}
            }
          }
          if(!finalRes)throw Error(mailaiText('运行失败'));
          if(finalRes){
            globalThis.turnAction?.(card,finalRes.ok?'applied':'failed');
            if(finalRes.log)logBox.textContent=finalRes.log;
            actions.innerHTML=`<span class="skill-approval-status">${esc(finalRes.ok?mailaiText('已运行完成'):mailaiText('脚本退出异常'))}</span>`;
            showOutputs(finalRes.outputs);
          }
        }catch(e){
          globalThis.turnAction?.(card,'failed',e.message);
          actions.innerHTML=`<span class="skill-approval-status is-err">${esc(e.message||mailaiText('运行失败'))}</span>`;
        }
      };
      actions.querySelector('[data-approve="once"]').onclick=()=>runApprove(false);
      if(!art.local)actions.querySelector('[data-approve="always"]').onclick=()=>runApprove(true);
      actions.querySelector('[data-approve="deny"]').onclick=async()=>{
        actions.querySelectorAll('button').forEach(b=>b.disabled=true);
        if(!alive())return;
        globalThis.turnAction?.(card,'executing');
        const response=await fetch(url+'/approvals/'+encodeURIComponent(art.id)+'/deny',{method:'POST',headers:{'X-MailAI-Account':accountId}}).catch(()=>null);
        const decision=response?.ok?await response.json().catch(()=>null):null;
        if(decision?.state!=='denied'){
          globalThis.turnAction?.(card,'failed');
          actions.querySelectorAll('button').forEach(b=>b.disabled=false);
          toast(mailaiText('操作执行失败，请稍后重试。'),'error');
          return;
        }
        globalThis.turnAction?.(card,'cancelled');
        actions.innerHTML=`<span class="skill-approval-status">${esc(mailaiText('已拒绝运行'))}</span>`;
      };
      return;
    }
    if(art.kind==='skill_files'){
      const fmtSize=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
      card.classList.add('skill-files-card');
      card.innerHTML=`<strong>${esc(art.skill||mailaiText('脚本生成文件'))}</strong><small>${esc(art.script||'')}</small><div class="skill-file-list"></div>`;
      const box=card.querySelector('.skill-file-list');
      for(const f of art.files||[]){
        const b=document.createElement('button');
        b.type='button';
        b.className='skill-file-btn';
        b.innerHTML=`<span>${esc(f.filename)}</span><small>${esc(fmtSize(f.size||0))}</small>`;
        const ext=(f.filename.split('.').pop()||'bin').toLowerCase();
        b.onclick=()=>saveOutput(b,accountId,alive,'outputs',f.id,ext,f.filename);
        box.append(b);
      }
      return;
    }
    if(art.kind==='skill_report'){
      const links=value=>value.split(', ').filter(Boolean).map(id=>`<button type="button" class="skill-source-pill" data-email-id="${Number(id)}" data-source-account="${esc(accountId)}" title="${esc(mailaiText('查看原邮件'))}">${esc(mailaiText('原信'))} #${Number(id)}</button>`).join(' ');
      const row=cells=>`<tr>${cells.slice(0,-1).map(value=>`<td>${esc(value)}</td>`).join('')}${showSources?`<td>${links(cells.at(-1))}</td>`:''}</tr>`;
      const headers=[...art.headers.slice(0,-1),mailaiText('原信')];
      const showSources=art.rows.some(cells=>cells.at(-1));
      if(!showSources)headers.pop();
      card.classList.add('skill-report');
      card.innerHTML=`<strong>${esc(art.title)}</strong>
        <div class="skill-table"><table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${art.rows.map(row).join('')}</tbody></table></div>
        <div class="skill-export"><small>${esc(mailaiText('下载'))}</small></div>`;
      if(art.inline){
        const details=document.createElement('details');
        details.innerHTML=`<summary>${esc(mailaiText('查看报告表格'))}</summary>`;
        details.append(card.querySelector('.skill-table'));
        card.querySelector('.skill-export').before(details);
      }
      const expandBtn=document.createElement('button');expandBtn.type='button';expandBtn.textContent=mailaiText('宽屏查看');
      expandBtn.onclick=()=>{
        const next=!window.mailaiAssistantDivider?.isExpanded?.();
        window.mailaiAssistantDivider?.setExpanded?.(next);
        expandBtn.textContent=next?mailaiText('恢复窄栏'):mailaiText('宽屏查看');
      };
      card.querySelector('.skill-export').append(expandBtn);
      for(const [ext,label] of Object.entries({xlsx:'Excel',docx:'Word',pptx:'PPT',pdf:'PDF'})){
        const b=document.createElement('button');b.type='button';b.textContent=label;
        b.onclick=()=>saveOutput(b,accountId,alive,'reports',art.message_id,ext,
          art.title.replace(/[\\/:*?"<>|]/g,'_')+'.'+ext);
        card.querySelector('.skill-export').append(b);
      }
      return;
    }
    if(art.kind==='skill_menu'){
      if(art.discover){
        const more=document.createElement('button');
        more.type='button';more.textContent=mailaiText('发现技能');
        more.onclick=()=>{if(alive())open('discover');};
        card.append(more);
      }
      for(const item of art.items){
        if(!art.question||!item.digest){invoke(item.title,mailaiText('运行技能 ')+item.name);continue;}
        const choice=document.createElement('button');
        choice.type='button';choice.textContent=item.title+' · '+item.name;
        choice.onclick=()=>{
          if(alive()&&!assistantController)window.mailaiSkillPicker.select({...item,enabled:true},art.question);
        };
        card.append(choice);
      }
      return;
    }
    if(art.waiting){
      if(art.waiting==='keyword'){card.remove();return;}
      for(const option of [mailaiText('上周'),mailaiText('本周')])invoke(option,option);return;
    }
    if(art.points){
      for(const p of art.points){
        const line=document.createElement('p');
        line.innerHTML=esc(p.text)+' '+p.ids.map(id=>`<button type="button" data-email-id="${Number(id)}">${esc(mailaiText('原信'))}</button>`).join(' ');
        card.append(line);
      }
      if(!art.points.length)card.remove();
      return;
    }
    if(!art.run_id||art.compact){card.remove();return;}
    const path=url+'/runs/'+art.run_id;
    let row;
    const error=e=>{
      if(!alive())return;
      const alert=card.querySelector('[role=alert]')||document.createElement('p');
      alert.setAttribute('role','alert');alert.textContent=mailaiSystemMessage(e.message);card.append(alert);
    };
    async function refresh(){
      try{
        row=await api(path,{accountId});
        if(!alive())return;
        const running=row.state==='running';
        card.innerHTML=summary(row,art.topic)+
          (running?button('cancel',mailaiText('停止运行')):`<details class="skill-add"><summary>${esc(mailaiText('补件或重新核对'))}</summary>
            <form><small>${esc(mailaiText('优先使用所选文件，未选时从邮件识别。每份最大 12 MB，合计 24 MB。'))}</small>
            ${inputs(row.options)}
            ${row.options.ai_review?`<label><input name="ai_review" type="checkbox" checked>${esc(mailaiText('再次使用 AI 深度分析'))}</label>`:''}
            <label><input name="verify" type="checkbox">${esc(mailaiText('只读核对服务器收件记录'))}</label>
            <small>${esc(mailaiText('默认仅预览本机已同步邮件。核验会联网检查邮件编号、时间和大小，原信不齐时暂停。'))}</small>
            <button type="submit">${esc(mailaiText('开始核对'))}</button></form></details>`);
        if(running)setTimeout(()=>{if(alive())refresh();},1800);
        else card.querySelector('form').onsubmit=async event=>{
          event.preventDefault();
          if(!alive()||assistantController)return;
          const form=event.currentTarget,btn=form.querySelector('button');
          if(btn.disabled)return;
          btn.disabled=true;
          try{
            const files=await uploads(form.elements,alive);
            if(!alive()||!files)return;
            const data={...row.options,files,ai_review:Boolean(form.elements.ai_review?.checked),verify:form.elements.verify.checked,conversation_id:conversation,
              bsms_from:form.elements.bsms_from.value,bsms_to:form.elements.bsms_to.value,
              name:art.name,digest:art.digest,resume:row.id};
            await api(url+'/runs',{accountId,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
            if(alive()&&!assistantController)await loadAssistantConversation(conversation);
          }catch(e){error(e);}finally{btn.disabled=false;}
        };
        window.mailaiAssistantScroll?.changed();
      }catch(e){error(e);}
    }
    card.onclick=async e=>{
      const b=e.target.closest('[data-skill]');
      if(!b||!alive())return;
      const {skill:a,value:v}=b.dataset;
      try{
        if(a==='source')return goToAssistantEmail(Number(v));
        if(a==='download')await download(b,row,v,accountId,alive);
        if(a==='cancel'||a==='pin'||a==='unpin'){
          b.disabled=true;
          try{
            await api(path+'/'+a,{accountId,method:'POST',body:'{}'});
            if(a==='cancel') await refresh();
            else if(alive()){
              row.pinned=a==='pin';
              b.dataset.skill=row.pinned?'unpin':'pin';
              b.textContent=row.pinned?mailaiText('取消固定'):mailaiText('固定结果');
            }
          }finally{b.disabled=false;}
        }
      }catch(err){error(err);}
    };
    refresh();
  }
  function download(btn,row,role,accountId,active){
    const file=row.outputs.find(x=>x.role===role);
    return saveOutput(btn,accountId,active,'runs',row.id,role,file.filename);
  }
  function command(q){
    const text=String(q||'').trim().replace(/[？?。！!]+$/u,'');
    if(/^(?:(?:小邮[，, ]*)?(?:请|帮我|给我)?(?:打开)?(?:发现技能|推荐(?:一下|几个|哪些)?(?:好用的|实用的)?技能|有(?:什么|哪些)(?:好用的|实用的)?技能推荐|技能推荐)|discover skills|recommend skills)$/iu.test(text)){
      open('discover');return true;
    }
    if(/^(?:(?:请|帮我)?(?:打开|查看|管理|导入)(?:我的)?(?:小邮)?技能(?:库)?|\/skills|技能库)$/iu.test(text)){open();return true;}
    return false;
  }
  window.mailaiSkills={open,show,command,reset,renderChat};
})();
