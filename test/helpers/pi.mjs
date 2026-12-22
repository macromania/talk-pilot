export function fakePi() {
    const handlers = new Map();
    const commands = new Map();
    const sent = [];
    const notifications = [];
    const selections = [];
    const ctx = {
        hasUI: true,
        model: { id: "test-model" },
        isIdle: () => true,
        ui: {
            notify: (message, level) => notifications.push({ message, level }),
            async select(title, options) {
                selections.push({ title, options });
                return options[0];
            },
        },
    };
    return {
        commands, sent, notifications, selections, ctx,
        on(type, handler) {
            if (!handlers.has(type)) handlers.set(type, new Set());
            handlers.get(type).add(handler);
            return () => handlers.get(type).delete(handler);
        },
        registerCommand: (name, command) => commands.set(name, command),
        sendUserMessage: (content, options) => sent.push({ content, options }),
        async fire(type, event = {}, context = ctx) {
            for (const handler of handlers.get(type) ?? []) await handler(event, context);
        },
    };
}
