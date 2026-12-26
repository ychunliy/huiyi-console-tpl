// This function runs in the extension's isolated world, including seller page frames.
async function sellerPage(action, job) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const text = el => (el?.innerText || '').replace(/\s+/g, '');
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const exact = label => all('button,a,span,div,li,label,[role=option]').reverse().find(el => text(el) === label);
  const parent = (node, matches) => {
    while (node && node !== document.body && !matches(node)) node = node.parentElement;
    return node === document.body ? null : node;
  };
  const until = async (fn, reason) => {
    for (let i = 0; i < 60; i++) {
      const value = fn();
      if (value) return value;
      await sleep(250);
    }
    throw new Error(reason);
  };
  const label = job.status === 'paid' ? '买家已付款' : '卖家已发货';
  const page = text(document.body);
  function continueButtons() {
    // 千牛的图标字体、关闭按钮和按钮内空格可能出现在 innerText 中。
    const clean = el => text(el).normalize('NFKC').replace(/[×✕✖❌\u200b-\u200f\ufeff\ue000-\uf8ff]/g, '');
    const matches = new Set();
    for (const el of all('button,[role=button],a,span,div')) {
      if (clean(el) !== '确定' || el.closest(':disabled,[aria-disabled=true],[class*="disabled"]')) continue;
      const button = el.closest('button,[role=button],a') || el;
      const dialog = parent(button, node => /^(?:关闭)?前往新页面继续浏览[?](?:关闭)?确定(?:关闭)?$/.test(clean(node)));
      if (dialog && clean(button) === '确定') matches.add(button);
    }
    return [...matches].filter(el => ![...matches].some(other => other !== el && el.contains(other)));
  }
  const navigation = job.phase === 'report' && /前往新页面继续浏览[？?]/.test(page);
  if (action === 'confirmNavigation') {
    const buttons = navigation ? continueButtons() : [];
    if (buttons.length !== 1) return { clicked: false };
    const button = buttons[0];
    button.scrollIntoView({ block: 'nearest' });
    if (job.navigationAttempts) {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        const EventType = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        button.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true, view: window }));
      }
    }
    if (button.isConnected) button.click();
    return { clicked: true };
  }
  if (action === 'probe') {
    const isShop = value => /^gr旗舰店$/i.test((value || '').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]/g, ''));
    const shop = all('span,a,div,strong,p,em,b,small,button,[title],[aria-label],img[alt]').some(el => {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= 160 || rect.right <= 0 || rect.left >= innerWidth) return false;
      if (el.closest('[role=listbox],[role=menu],table,[aria-hidden=true]')) return false;
      const lines = (el.innerText || '').trim().split(/\r?\n/);
      return isShop(text(el)) || (lines.length === 2 && isShop(lines[0]) && isShop(lines[1])) ||
        [el.title, el.alt, el.getAttribute('aria-label')].some(isShop);
    });
    const unopened = all('span,a,div,strong,p,button').some(el => text(el) === '未开店' &&
      el.getBoundingClientRect().top < 160 && el.getBoundingClientRect().bottom > 0 && !el.closest('[role=menu],[role=listbox],table'));
    const search = Boolean(exact('搜索订单'));
    const batch = Boolean(exact('批量导出'));
    const collapsed = Boolean(exact('展开筛选项')) && page.includes('近3个月');
    return { shop, unopened, search, batch, navigation, form: (search && batch) || collapsed,
      reports: page.includes('报表申请时间') && (page.includes('订单导出报表') || page.includes('报表类型')), privacy: page.includes('敏感的用户个人信息'),
      link: Boolean(exact('查看已生成报表')) };
  }
  try {
    if (action === 'search' || action === 'resume') {
      async function expandFilters() {
        const expand = exact('展开筛选项');
        if (!expand) return;
        expand.click();
        await until(() => !exact('展开筛选项') && exact('创建时间') && exact('批量导出'), '订单筛选项未展开');
      }
      await expandFilters();
      if (action === 'search' && job.reused) {
        const recent = exact('近3个月');
        if (recent && parent(recent, el => text(el).includes('待发货') && text(el).includes('已发货') && text(el).length < 160)) {
          recent.click();
          await sleep(800);
          await expandFilters();
        }
        const reset = exact('清除条件');
        if (!reset) throw new Error('当前订单页无法清除旧筛选，请展开筛选项后重试');
        reset.click();
        await sleep(700);
        await expandFilters();
      }
      const field = () => parent(exact('订单状态'), el => /订单状态(全部|买家已付款|卖家已发货)/.test(text(el)) && text(el).length < 30);
      const control = await until(field, '找不到订单状态');
      if (!text(control).includes(label)) {
        const selected = [...control.querySelectorAll('*')].find(el => text(el) === '全部');
        (control.querySelector('[role=combobox],input,.next-select,.ant-select-selector') || selected || control).click();
        (await until(() => exact(label), '请选择订单状态')).click();
      }
      await sleep(450);
      const dateFields = () => {
        const group = parent(exact('创建时间'), el => [...el.querySelectorAll('input')].filter(visible).length === 2);
        return group && [...group.querySelectorAll('input')].filter(visible);
      };
      await until(dateFields, '找不到创建时间范围');
      const dates = [job.start, job.end];
      const values = [job.start + ' 00:00:00', job.end + ' 23:59:59'];
      const matchesDate = (input, index) => input.value === dates[index] || input.value === values[index];
      const valid = () => text(field()).includes(label) && dateFields()?.every(matchesDate);
      const calendar = () => all('.ant-picker-dropdown,.next-date-picker2-wrapper,.next-date-picker2-panel,.next-range-picker-panel,[class*="picker-dropdown"],[class*="picker-panel-container"]').at(0);
      // 千牛的双月弹窗在表单外单独渲染，两个日期选好后才开放时间输入。
      function splitPicker() {
        const inputs = all('input').filter(el => /^(YYYY-MM-DD|HH:mm:ss)$/i.test(el.placeholder.trim()));
        if (inputs.length !== 4 || inputs.some((el, i) => /^YYYY/i.test(el.placeholder) !== (i % 2 === 0))) return null;
        const panel = parent(inputs[0], el => el.contains(inputs[3]) && text(el).includes('确定'));
        return panel && { inputs, panel };
      }
      async function selectCalendarDay(index) {
        const target = dates[index];
        const [year, month, day] = target.split('-').map(Number);
        const monthNames = ['一','二','三','四','五','六','七','八','九','十','十一','十二'];
        const monthName = monthNames[month - 1] + '月';
        for (let turn = 0; turn < 5; turn++) {
          const picker = splitPicker();
          if (!picker) return false;
          const { panel } = picker;
          const enabled = el => visible(el) && !el.closest('[aria-disabled=true],:disabled,[class*="disabled"],[class*="other-month"],[class*="prev-month-day"],[class*="next-month-day"]');
          let cell = [...panel.querySelectorAll('[title],[data-date],[aria-label]')].find(el =>
            enabled(el) && [el.title, el.dataset.date, el.getAttribute('aria-label')].includes(target));
          if (!cell) {
            // Some calendars expose only the day number. Use the side with the correct month and year.
            const headers = [...panel.querySelectorAll('span,button,div,b,em,a')].filter(el =>
              visible(el) && [monthName, month + '月'].includes(text(el)));
            for (const header of headers) {
              const daySelector = 'td,[role=gridcell],button,span,div,li';
              const dayCells = el => [...el.querySelectorAll(daySelector)].filter(node =>
                visible(node) && /^\d{1,2}$/.test(text(node)) &&
                ![...node.children].some(child => text(child) === text(node)));
              const side = parent(header, el => panel.contains(el) && text(el).includes(String(year)) && dayCells(el).length >= 28);
              if (!side) continue;
              const cells = dayCells(side);
              if (cells.length > 42) continue;
              const first = cells.findIndex(el => Number(text(el)) === 1);
              const candidate = cells[first + day - 1];
              if (first >= 0 && candidate && enabled(candidate) && Number(text(candidate)) === day) {
                cell = candidate;
                break;
              }
            }
          }
          if (cell) {
            (cell.querySelector('button,span,div') || cell).click();
            await sleep(450);
            if (splitPicker()?.inputs[index * 2].value === target) return true;
            dateIssue = `已点击 ${target}，日期框未更新`;
            return false;
          }
          const headings = [...panel.querySelectorAll('span,button,div,b,em,a')].filter(visible)
            .map(text).filter(value => /^(?:[一二三四五六七八九十]{1,2}|\d{1,2})月$/.test(value));
          const months = [...new Set(headings)].map(value => {
            const name = value.slice(0, -1);
            return Number(name) || monthNames.indexOf(name) + 1;
          });
          // 重试时日历可能已经翻过目标月，按照当前显示月份选择方向。
          let forward = index === 1;
          if (months.length && !months.includes(month)) {
            const delta = (month - months[0] + 12) % 12;
            forward = delta > 0 && delta <= 6;
          }
          const direction = forward ? 'next' : 'prev';
          const arrow = [...panel.querySelectorAll('button,a,span,i,div,[role=button]')].find(el => enabled(el) &&
            ([forward ? '›' : '‹', forward ? '>' : '<'].includes(text(el)) ||
              el.matches(`[class*="${direction}-month"],[class*="month-${direction}"],[title="${forward ? '下个月' : '上个月'}"],[aria-label="${forward ? '下个月' : '上个月'}"]`)));
          if (!arrow || months.includes(month) && text(panel).includes(String(year))) {
            dateIssue = `日历显示${months.join('、') || '未知'}月，未定位到 ${target}`;
            return false;
          }
          arrow.click();
          await sleep(400);
        }
        return false;
      }
      let dateIssue;
      const enabled = el => visible(el) && !el.closest(':disabled,[aria-disabled=true],[class*="disabled"]');
      function pickerButton(panel, name) {
        return [...panel.querySelectorAll('button,[role=button],a,span,div')].reverse()
          .find(el => text(el) === name && enabled(el));
      }
      function timeColumns(panel) {
        // Only consider numeric lists inside this range picker, never calendar cells.
        return [...panel.querySelectorAll('ul,ol,div,section,[role=listbox]')].filter(group => {
          const items = group.children;
          if (items.length < 24 || !visible(group)) return false;
          const first = [...items].findIndex(item => /^0{1,2}$/.test(text(item)));
          return first >= 0 && text(items[first + 23]) === '23';
        });
      }
      async function activateDate(index) {
        const picker = splitPicker();
        if (!picker) return false;
        const toggle = pickerButton(picker.panel, '选择日期');
        if (toggle) {
          toggle.click();
          await sleep(400);
        }
        const input = splitPicker()?.inputs[index];
        if (!input) return false;
        input.focus();
        input.click();
        await sleep(300);
        const current = splitPicker();
        if (current && !timeColumns(current.panel).length) return true;

        // With empty dates the time view can disable its own calendar switch.
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        await sleep(300);
        if (splitPicker()) {
          const label = exact('创建时间');
          for (const type of ['mousedown', 'mouseup', 'click']) {
            label?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
          }
          await sleep(350);
        }
        if (!splitPicker()) {
          const outer = dateFields()?.[0];
          outer?.focus();
          outer?.click();
          await sleep(450);
        }
        const reopened = splitPicker();
        return reopened && !timeColumns(reopened.panel).length;
      }
      async function selectTime(index, target) {
        const picker = splitPicker();
        if (!picker) return false;
        const panel = picker.panel;
        // In the dual clock view the columns already identify the endpoint.
        // Focusing a time input can reset the start date to today.
        if (!timeColumns(panel).length) {
          pickerButton(panel, '选择时间')?.click();
          await sleep(450);
        }
        const current = splitPicker();
        if (!current) return false;
        if (timeColumns(current.panel).length !== 6) {
          const input = current.inputs[index];
          input.focus();
          input.click();
          await sleep(300);
        }
        for (const [part, value] of target.split(':').entries()) {
          const columns = timeColumns(splitPicker()?.panel || panel);
          if (columns.length !== 3 && columns.length !== 6) {
            dateIssue = `时间选择器显示 ${columns.length} 列，无法核对时分秒`;
            return false;
          }
          const offset = columns.length === 6 && index === 3 ? 3 : 0;
          const option = [...columns[offset + part].children].find(el =>
            /^\d{1,2}$/.test(text(el)) && Number(text(el)) === Number(value) && enabled(el));
          if (!option) return false;
          option.scrollIntoView({ block: 'nearest' });
          (option.firstElementChild || option).click();
          await sleep(250);
        }
        return splitPicker()?.inputs[index].value === target;
      }
      async function typeField(input, value) {
        input.click();
        input.focus();
        await sleep(250);
        if (!input.isConnected) return;
        input.select();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(300);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        await sleep(250);
        input.blur();
        await sleep(300);
      }
      async function fillSplitPicker() {
        const expected = [dates[0], '00:00:00', dates[1], '23:59:59'];
        const names = ['开始日期', '开始时间', '结束日期', '结束时间'];
        // A switch to the clock can reset the dates. Repair the range once
        // while preserving times that were already selected.
        for (let pass = 0; pass < 2; pass++) {
          for (const i of [0, 2, 1, 3]) {
            if (splitPicker()?.inputs[i].value === expected[i]) continue;
            dateIssue = `千牛未接受${names[i]}`;
            const isTime = i === 1 || i === 3;
            if (isTime) {
              if (splitPicker()?.inputs[i].disabled) await sleep(500);
              const picker = splitPicker();
              if (!picker) return false;
              if (timeColumns(picker.panel).length || pickerButton(picker.panel, '选择时间')) {
                if (await selectTime(i, expected[i])) continue;
                if (timeColumns(splitPicker()?.panel || picker.panel).length) return false;
              }
            } else {
              if (!await activateDate(i)) {
                dateIssue = '时间面板未切回日历';
                return false;
              }
              if (await selectCalendarDay(i / 2)) continue;
            }
            const input = splitPicker()?.inputs[i];
            if (!input) return false;
            if (!input.disabled && !input.readOnly) await typeField(input, expected[i]);
            if (splitPicker()?.inputs[i].value === expected[i]) continue;
            if (!isTime || !await selectTime(i, expected[i])) return false;
          }
          await sleep(300);
          if (splitPicker()?.inputs.every((el, i) => el.value === expected[i])) break;
        }
        const picker = splitPicker();
        if (picker && !picker.inputs.every((el, i) => el.value === expected[i])) {
          dateIssue = '切换时间后日期范围发生变化';
          return false;
        }
        dateIssue = '等待日期范围确认';
        if (!picker) return false;
        const ok = pickerButton(picker.panel, '确定');
        if (!ok) return false;
        ok.click();
        await sleep(600);
        dateIssue = '日期确认后未能核对创建时间';
        return !splitPicker() && valid();
      }
      async function confirmDate(index) {
        const panel = calendar();
        if (!panel) return;
        const columns = [...panel.querySelectorAll('[class*="time-panel-column"]')].filter(visible);
        if (columns.length === 3) {
          const time = values[index].slice(11).split(':');
          for (const [part, column] of columns.entries()) {
            const option = [...column.querySelectorAll('li')].find(el => visible(el) && text(el) === time[part]);
            if (option && !option.matches('[aria-disabled=true],[class*="disabled"]')) {
              (option.firstElementChild || option).click();
              await sleep(100);
            }
          }
        }
        const ok = [...panel.querySelectorAll('button')].find(el => visible(el) && !el.disabled && ['确定', '确认'].includes(text(el)));
        if (ok) ok.click();
      }
      async function chooseDay(index) {
        const target = dates[index];
        for (let attempt = 0; attempt < 5; attempt++) {
          const panel = calendar();
          if (!panel) return false;
          const cells = [...panel.querySelectorAll('[title],[data-date]')].filter(visible);
          const cell = cells.find(el => [el.title, el.dataset.date].includes(target) &&
            !el.matches('[aria-disabled=true],[class*="disabled"]') && (!el.matches('.ant-picker-cell') || el.matches('.ant-picker-cell-in-view')));
          if (cell) {
            (cell.querySelector('[class*="cell-inner"]') || cell).click();
            await sleep(250);
            await confirmDate(index);
            return true;
          }
          const direction = index ? 'next' : 'prev';
          const arrow = [...panel.querySelectorAll(`[class*="header-${direction}-btn"],[class*="${direction}-month"],button[title*="${index ? '下个月' : '上个月'}"]`)]
            .find(el => visible(el) && !el.disabled);
          if (!arrow) return false;
          arrow.click();
          await sleep(300);
        }
        return false;
      }
      async function fillRange(useCalendar) {
        for (const index of [0, 1]) {
          // A range picker can replace both inputs when the first date is committed.
          const input = dateFields()?.[index];
          if (!input) return false;
          input.focus();
          input.click();
          await sleep(300);
          if (splitPicker()) return fillSplitPicker();
          if (input.readOnly || useCalendar) {
            if (!await chooseDay(index)) return false;
          } else {
            const value = input.type === 'date' ? dates[index] : values[index];
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(200);
            if (calendar()?.querySelector('button[class*=ok], [class*="-ok"] button')) await confirmDate(index);
            else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
          }
          await sleep(400);
          const current = dateFields()?.[index];
          if (!current || !matchesDate(current, index)) return false;
        }
        dateFields()?.[1].blur();
        await sleep(350);
        return valid() && !calendar();
      }
      if (action === 'resume' && (splitPicker() || !valid()) && text(field()).includes(label)) {
        if (splitPicker()) await fillSplitPicker();
        else await fillRange(false);
      }
      if (action === 'search' && splitPicker()) await fillSplitPicker();
      else if (action === 'search' && !valid() && !await fillRange(false) && !dateIssue) {
        // Some range pickers discard typed values. Retry via calendar cells before handing off.
        const active = dateFields()?.find(input => input === document.activeElement);
        active?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        active?.blur();
        await sleep(350);
        if (!valid()) await fillRange(true);
      }
      if (!valid() || splitPicker() || calendar()) return { manual: true, dateIssue };
      const total = () => text(document.body).match(/共查询到([\d,]+)个订单/)?.[1];
      const before = total();
      let changed = false;
      const observer = new MutationObserver(records => {
        if (records.some(record => [...record.addedNodes, ...record.removedNodes, record.target].some(node =>
          /共查询到|没有符合条件|订单编号|订单号：/.test(node.textContent?.slice(0, 100)) || /loading|spinner/i.test(node.className || '')))) changed = true;
      });
      observer.observe(document.body, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      try {
        exact('搜索订单').click();
        await sleep(1200);
        const result = await until(() => (changed || total() !== before) && !all('[aria-busy=true],.next-loading-tip,.ant-spin-spinning').length && total(), '未确认查询已完成，请核对千牛结果');
        await sleep(900);
        if (!valid() || total() !== result) throw new Error('搜索结果仍在变化，请重试');
        const count = Number(result.replaceAll(',', ''));
        if (!count && !/没有符合条件|没有符合您|暂无订单|暂无数据|没有查询到/.test(text(document.body))) throw new Error('未确认空订单提示');
        return { count };
      } finally { observer.disconnect(); }
    }
    if (action === 'confirmExport') {
      const notice = '您要下载的信息中包含大量敏感的用户个人信息。除您另行获得用户的明确同意外，您仅可将订单相关的用户个人信息用于交付商品/服务、提供售后服务等交易履约的必要用途。' +
        '一旦非法使用或向他人非法提供用户个人信息的，淘宝平台可按照平台规则进行违规处置，店铺经营主体及相关责任人员也将面临监管部门行政处罚乃至承担刑事责任。';
      // 千牛可能把提示挂在顶层，报表按钮仍在子页面中。
      const normalize = value => value.normalize('NFKC').replace(/[，,。.!！、：:；;×✕\u200b-\u200d\ufeff]/g, '');
      const expected = normalize(`请您注意${notice}点击了解违规后果取消确认`);
      const buttons = all('button,[role=button],a,span,div').filter(el => text(el) === '确认' &&
        !el.closest(':disabled,[aria-disabled=true],[class*="disabled"]') &&
        ![...el.children].some(child => text(child) === '确认'));
      const matches = buttons.filter(button => {
        const dialog = parent(button, el => text(el).includes('请您注意') && text(el).includes('敏感的用户个人信息'));
        if (!dialog) return false;
        const actual = normalize(text(dialog));
        return actual === expected || actual === expected.replace('取消确认', '确认取消');
      });
      if (matches.length !== 1) return { clicked: false, reason: buttons.length ? '导出提示正文或按钮布局不匹配' : '未找到可点击的确认按钮' };
      (matches[0].closest('button,[role=button],a') || matches[0]).click();
      return { clicked: true };
    }
    if (action === 'generate') {
      exact('批量导出').click();
      await until(() => exact('生成报表'), '找不到生成报表按钮');
      const report = exact('订单报表');
      if (!report) throw new Error('请检查报表类型');
      report.click();
      await sleep(350);
      (await until(() => exact('生成报表'), '生成报表按钮未就绪')).click();
      return { generated: true };
    }
    if (action === 'open') {
      const link = exact('查看已生成报表');
      if (!link) return { opened: false };
      (link.closest('a,button,[role=button]') || link).click();
      return { opened: true };
    }
    if (action === 'matchReport' || action === 'download') {
      const buttons = all('button,a,span,div,[role=button]').filter(el => !el.closest(':disabled,[aria-disabled=true]') && text(el) === '下载订单报表' && ![...el.children].some(child => text(child) === '下载订单报表'));
      const matches = buttons.filter(button => {
        const card = parent(button, el => text(el).includes('报表申请时间'));
        const info = text(card).replace(/(申请时间|创建时间|报表类型|订单状态):/g, '$1：');
        const stamp = info.match(/报表申请时间[：:](\d{4}-\d\d-\d\d)(\d\d:\d\d:\d\d)/);
        if (!stamp || info.split('报表申请时间').length !== 2) return false;
        const when = Date.parse(`${stamp[1]}T${stamp[2]}+08:00`);
        const endTime = info.match(/[到至](\d{4}-\d\d-\d\d)(\d\d:\d\d:\d\d)/);
        if (!endTime || Date.parse(`${endTime[1]}T${endTime[2]}+08:00`) < job.opened - 5000) return false;
        return when >= job.requested - 2000 && when <= Date.now() + 5000 && info.includes(`订单状态：${label}`) &&
          info.includes(`创建时间：${job.start}00:00:00`) && endTime[1] === job.end && info.includes('报表类型：订单报表');
      });
      if (matches.length > 1) throw new Error('匹配到多个新报表，请人工核对');
      if (!matches.length) return { pending: true };
      if (action === 'matchReport') return { ready: true };
      const button = matches[0].closest('button,a,[role=button]') || matches[0];
      button.scrollIntoView({ block: 'center' });
      button.click();
      return { clicked: true };
    }
  } catch (error) {
    return { error: error instanceof TypeError ? '千牛页面布局已变化，请截图当前页面' : error.message };
  }
}
