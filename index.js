const presetTypes = [
    ['openai', '聊天补全预设', 'openai_setting_names'],
    ['textgenerationwebui', '文本补全预设', 'textgenerationwebui_preset_names'],
    ['kobold', 'KoboldAI 预设', 'koboldai_setting_names'],
    ['novel', 'NovelAI 预设', 'novelai_setting_names'],
    ['instruct', '指令模板', 'instruct'],
    ['context', '上下文模板', 'context'],
    ['sysprompt', '系统提示词', 'sysprompt'],
    ['reasoning', '推理模板', 'reasoning'],
];

async function post(route, payload = {}, readJson = false) {
    const response = await fetch('/api/' + route, {
        method: 'POST',
        headers: SillyTavern.getContext().getRequestHeaders(),
        body: JSON.stringify(payload),
        cache: 'no-store',
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    if (readJson) return response.json();
}

function names(values) {
    return (Array.isArray(values) ? values : [])
        .map(value => typeof value === 'string' ? value : value?.name)
        .filter(name => typeof name === 'string' && name.length);
}

function asset(type, name, route, payload, detail = '') {
    return { key: JSON.stringify([type, payload]), type, name, route, payload, detail };
}

const sources = [
    ['预设、世界书和主题', 'settings/get', data => [
        ...presetTypes.flatMap(([apiId, type, field]) => names(data[field]).map(name =>
            asset(type, name, 'presets/delete', { name, apiId }))),
        ...names(data.world_names).map(name => asset('世界书', name, 'worldinfo/delete', { name })),
        ...names(data.themes).map(name => asset('主题', name, 'themes/delete', { name })),
    ]],
    ['角色卡', 'characters/all', data => data
        .filter(card => typeof card?.avatar === 'string' && card.avatar.endsWith('.png'))
        .map(card => asset('角色卡', card.name || card.avatar, 'characters/delete',
            { avatar_url: card.avatar, delete_chats: false }, card.avatar))],
    ['背景图', 'backgrounds/all', data => data.images
        .map(image => typeof image === 'string' ? image : image?.filename)
        .filter(filename => typeof filename === 'string' && filename.length)
        .map(bg => asset('背景图', bg, 'backgrounds/delete', { bg }))],
];

function element(parent, tag, content = '') {
    const node = document.createElement(tag);
    node.textContent = content;
    parent.append(node);
    return node;
}

function button(parent, label, action) {
    const node = element(parent, 'button', label);
    node.type = 'button';
    node.className = 'menu_button';
    node.addEventListener('click', action);
    return node;
}

function describe(item) {
    return item.detail ? item.name + '（' + item.detail + '）' : item.name;
}

function validateDeleteTarget({ route, payload }) {
    const filename = payload.avatar_url ?? payload.bg
        ?? (route === 'presets/delete' ? payload.name : payload.name + '.json');
    // Refuse names the server would rewrite to another deletion target.
    if (/[<>:"/\\|?*\x00-\x1f\x80-\x9f]/.test(filename)
        || /[. ]$/.test(filename)
        || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(filename)
        || new TextEncoder().encode(filename).length > 255) {
        throw new Error('文件名不符合酒馆删除接口的要求');
    }
}

function mount(menu) {
    const dialog = element(document.body, 'dialog');
    dialog.className = 'st-bulk-delete';
    dialog.setAttribute('aria-label', '批量删除资源');
    const header = element(dialog, 'header');
    element(header, 'h3', '批量删除资源');
    const close = button(header, '关闭', () => dialog.close());
    const browsing = element(dialog, 'section');
    const toolbar = element(browsing, 'div');
    toolbar.className = 'st-bulk-toolbar';
    const filter = element(toolbar, 'select');
    filter.setAttribute('aria-label', '资源类别');
    const search = element(toolbar, 'input');
    search.type = 'search';
    search.placeholder = '搜索名称或文件名';
    search.setAttribute('aria-label', search.placeholder);
    const all = button(toolbar, '全选筛选结果', () => {
        visible().forEach(item => selected.add(item.key));
        render();
    });
    const clear = button(toolbar, '清空选择', () => {
        selected.clear();
        render();
    });
    const list = element(browsing, 'div');
    list.className = 'st-bulk-list';
    const footer = element(browsing, 'footer');
    const review = button(footer, '核对删除清单', confirmSelection);
    const confirmation = element(dialog, 'section');
    confirmation.hidden = true;
    const summary = element(confirmation, 'p');
    const preview = element(confirmation, 'ul');
    preview.className = 'st-bulk-list';
    const back = button(confirmation, '返回修改', () => showConfirmation(false));
    const remove = button(confirmation, '永久删除', () => deleteBatch());
    remove.classList.add('st-bulk-danger');
    const status = element(dialog, 'p');
    status.setAttribute('role', 'status');
    const failures = element(dialog, 'ul');
    failures.className = 'st-bulk-failures';
    const reload = button(dialog, '刷新酒馆页面', () => {
        if (window.confirm('刷新酒馆页面以同步原生菜单？')) location.reload();
    });
    reload.hidden = true;

    let items = [];
    let batch = [];
    let busy = false;
    let deletedAny = false;
    let openGeneration = 0;
    const selected = new Set();

    function visible() {
        const query = search.value.trim().toLocaleLowerCase();
        return items.filter(item => (!filter.value || item.type === filter.value)
            && describe(item).toLocaleLowerCase().includes(query));
    }

    function render() {
        const shown = visible();
        list.replaceChildren();
        for (const item of shown) {
            const label = element(list, 'label');
            const check = element(label, 'input');
            check.type = 'checkbox';
            check.checked = selected.has(item.key);
            check.addEventListener('change', () => {
                if (check.checked) selected.add(item.key);
                else selected.delete(item.key);
                updateButtons(shown.length);
            });
            element(label, 'span', item.type + ' · ' + describe(item));
        }
        if (!shown.length) element(list, 'p', '没有匹配的资源');
        updateButtons(shown.length);
    }

    function updateButtons(count) {
        all.disabled = busy || !count;
        clear.disabled = busy || !selected.size;
        review.disabled = busy || !selected.size;
        review.textContent = '核对删除清单（' + selected.size + ' 项）';
    }

    function showConfirmation(show) {
        browsing.hidden = show;
        confirmation.hidden = !show;
        if (show) back.focus();
        else review.focus();
    }

    function confirmSelection() {
        batch = items.filter(item => selected.has(item.key));
        if (!batch.length) return;
        summary.textContent = '即将永久删除 ' + batch.length + ' 项资源。角色卡的聊天记录会保留。';
        preview.replaceChildren();
        for (const item of batch) element(preview, 'li', item.type + ' · ' + describe(item));
        showConfirmation(true);
    }

    async function deleteBatch() {
        if (busy || !batch.length) return;
        busy = true;
        close.disabled = back.disabled = remove.disabled = reload.disabled = true;
        failures.replaceChildren();
        const succeeded = new Set();
        for (const [index, item] of batch.entries()) {
            status.textContent = '正在删除 ' + (index + 1) + ' / ' + batch.length + ' · ' + describe(item);
            try {
                validateDeleteTarget(item);
                await post(item.route, item.payload);
                selected.delete(item.key);
                succeeded.add(item.key);
            } catch (error) {
                element(failures, 'li', item.type + ' · ' + describe(item) + '：' + error.message);
            }
        }
        items = items.filter(item => !succeeded.has(item.key));
        deletedAny ||= succeeded.size > 0;
        status.textContent = '已删除 ' + succeeded.size + ' 项，失败 ' + (batch.length - succeeded.size) + ' 项。'
            + (deletedAny ? ' 刷新酒馆页面后，原生菜单会同步。' : '');
        batch = [];
        busy = false;
        close.disabled = back.disabled = remove.disabled = reload.disabled = false;
        reload.hidden = !deletedAny;
        render();
        showConfirmation(false);
    }

    filter.addEventListener('change', render);
    search.addEventListener('input', render);
    dialog.addEventListener('cancel', event => {
        if (busy) event.preventDefault();
    });
    dialog.addEventListener('close', () => ++openGeneration);

    const entry = element(menu, 'div');
    entry.className = 'extensionMenuItem';
    const open = button(entry, '批量删除资源', async () => {
        if (dialog.open) return;
        const generation = ++openGeneration;
        items = [];
        batch = [];
        selected.clear();
        search.value = '';
        filter.replaceChildren(new Option('所有类别', ''));
        failures.replaceChildren();
        status.textContent = '正在读取资源列表…';
        browsing.hidden = false;
        confirmation.hidden = true;
        browsing.inert = true;
        list.replaceChildren();
        updateButtons(0);
        dialog.showModal();

        const results = await Promise.allSettled(sources.map(async ([, route, parse]) =>
            parse(await post(route, {}, true))));
        if (generation !== openGeneration || !dialog.open) return;
        const unique = new Map();
        results.forEach((result, index) => {
            if (result.status === 'fulfilled') {
                for (const item of result.value) unique.set(item.key, item);
            } else {
                element(failures, 'li', sources[index][0] + '读取失败：' + result.reason.message);
            }
        });
        items = [...unique.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
        for (const type of new Set(items.map(item => item.type))) filter.add(new Option(type, type));
        browsing.inert = false;
        status.textContent = deletedAny ? '刷新酒馆页面可同步原生菜单。' : '';
        render();
        search.focus();
    });
    open.className = 'list-group-item flex-container flexGap5 interactable';
}

const menu = document.getElementById('extensionsMenu');
if (menu) mount(menu);
