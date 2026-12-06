import readline from "readline";

export interface SelectorOption {
    name: string;
    value: any;
    selected: boolean;
}

export class Selector {
    private currentIndex = 0;
    private options: SelectorOption[];
    private title: string;

    constructor(title: string, options: SelectorOption[]) {
        this.title = title;
        this.options = options;
    }

    private render() {
        // Clear previous lines
        process.stdout.write("\x1b[?25l"); // Hide cursor
        readline.cursorTo(process.stdout, 0);

        // Clear the lines we used before (options + title + blank line)
        for (let i = 0; i <= this.options.length + 1; i++) {
            readline.clearLine(process.stdout, 0);
            process.stdout.write("\x1b[1A"); // Move up one line
        }
        readline.clearLine(process.stdout, 0);

        console.log(`\n${this.title}`);
        this.options.forEach((opt, idx) => {
            const isCurrent = idx === this.currentIndex;
            const checkbox = opt.selected ? "[\x1b[32mX\x1b[0m]" : "[ ]";
            const cursor = isCurrent ? "\x1b[36m>\x1b[0m " : "  ";
            const label = isCurrent ? `\x1b[36m${opt.name}\x1b[0m` : opt.name;
            console.log(`${cursor}${checkbox} ${label}`);
        });
        console.log("\x1b[2m(Use arrows to move, Space to toggle, Enter to confirm)\x1b[0m");
    }

    public async run(): Promise<any[]> {
        if (this.options.length === 0) return [];

        readline.emitKeypressEvents(process.stdin);
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(true);
        }

        // Initial render room (print blank lines to be cleared)
        console.log("\n".repeat(this.options.length + 1));
        this.render();

        return new Promise((resolve) => {
            const handleKey = (str: string, key: any) => {
                if (key.name === "up") {
                    this.currentIndex = (this.currentIndex - 1 + this.options.length) % this.options.length;
                    this.render();
                } else if (key.name === "down") {
                    this.currentIndex = (this.currentIndex + 1) % this.options.length;
                    this.render();
                } else if (key.name === "space") {
                    this.options[this.currentIndex].selected = !this.options[this.currentIndex].selected;
                    this.render();
                } else if (key.name === "return") {
                    process.stdin.setRawMode(false);
                    process.stdin.removeListener("keypress", handleKey);
                    process.stdout.write("\x1b[?25h"); // Show cursor
                    console.log("");
                    resolve(this.options.filter(o => o.selected).map(o => o.value));
                } else if (key.ctrl && key.name === "c") {
                    process.stdin.setRawMode(false);
                    process.exit();
                }
            };

            process.stdin.on("keypress", handleKey);
        });
    }
}
