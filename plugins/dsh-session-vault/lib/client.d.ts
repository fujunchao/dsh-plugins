import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client';
export declare const name = "dsh-session-vault/client";
export declare const inject: string[];
declare const NS = "dsh-session-vault";
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
    interface LocaleNamespaceMap {
        [NS]: 'nav' | 'summary';
    }
    /**
     * 插件页「内置插件配置」卡片槽（DSH 0.3.0-rc.2 的 `plugins.item` 契约）。
     * 本插件的 node_modules 没有安装 @deepseek-ai/dsh-client-ui-plugin-manager，
     * 这里只声明本插件用到的 owner 面：`view: 'summary'` 给一行摘要，`view: 'page'` 渲染完整面板。
     */
    interface SlotMap {
        'plugins.item': {
            kind: 'list';
            scope: 'root';
            owner: {
                readonly view: 'summary' | 'page';
                readonly form?: unknown;
            };
        };
        /**
         * 左侧栏的全局面板入口（DSH 0.3.0-rc.2 的 `sidebar.panellist` 契约）。
         * 本插件的 node_modules 没有安装 @deepseek-ai/dsh-client-ui-sidebar，
         * 这里只声明本插件用到的 owner 面：图标尺寸与选中态。
         */
        'sidebar.panellist': {
            kind: 'list';
            scope: 'root';
            owner: {
                readonly size: number;
                readonly active: boolean;
            };
        };
        /**
         * 左侧栏入口对应的主面板（`main` 的 keyed 槽，key 与 sidebar.panellist.id 相同）。
         * 同样缺少 @deepseek-ai/dsh-client-ui-layout 的类型包，这里只声明用到的形状。
         */
        'main': {
            kind: 'keyed';
            scope: 'root';
        };
    }
}
interface ClientContext {
    slots: SlotRegistry;
    effect(effect: () => void | (() => void), label?: string): void;
    sessions: ISessions;
    workspaces: IWorkspaces;
    locale: {
        getLocale(): {
            active: string;
        };
        subscribe(listener: () => void): () => void;
        register(namespace: string, dictionaries: Record<'zh' | 'en', Record<string, string>>): () => void;
        bind(namespace: string): (key: 'nav' | 'summary') => string;
    };
}
export declare function apply(ctx: ClientContext): void;
declare const _default: {
    name: string;
    inject: string[];
    apply: typeof apply;
};
export default _default;
//# sourceMappingURL=client.d.ts.map