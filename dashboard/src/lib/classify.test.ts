import { describe, expect, it } from "vitest";
import { classifyFrame, classifyFunctionKey, isCollapsibleCategory } from "./classify";

describe("classifyFrame", () => {
  it("classifies root, thread, and async task frames", () => {
    expect(classifyFrame({ raw: "all", name: "all", file: null, kind: "root" })).toBe("root");
    expect(
      classifyFrame({ raw: "tid:20896", name: "tid:20896", file: null, kind: "thread" }),
    ).toBe("thread");
    expect(
      classifyFrame({
        raw: "<task>:Task-10:0",
        name: "Task-10",
        file: null,
        kind: "async",
      }),
    ).toBe("async");
  });

  it("classifies user app code separately from uvicorn main.py:run", () => {
    expect(
      classifyFrame({ raw: "main.py:block:96", name: "block", file: "main.py", kind: "sync" }),
    ).toBe("app");
    expect(
      classifyFrame({
        raw: "main.py:_cpu_burn:43",
        name: "_cpu_burn",
        file: "main.py",
        kind: "sync",
      }),
    ).toBe("app");
    expect(
      classifyFrame({ raw: "main.py:run:655", name: "run", file: "main.py", kind: "sync" }),
    ).toBe("framework");
  });

  it("classifies framework and stdlib frames accurately", () => {
    expect(
      classifyFrame({
        raw: "routing.py:APIRouter.app:2965",
        name: "APIRouter.app",
        file: "routing.py",
        kind: "sync",
      }),
    ).toBe("framework");
    expect(
      classifyFrame({
        raw: "applications.py:FastAPI.__call__:1222",
        name: "FastAPI.__call__",
        file: "applications.py",
        kind: "sync",
      }),
    ).toBe("framework");
    expect(
      classifyFrame({
        raw: "windows_events.py:IocpProactor._poll:781",
        name: "IocpProactor._poll",
        file: "windows_events.py",
        kind: "sync",
      }),
    ).toBe("stdlib");
    expect(
      classifyFrame({
        raw: "tasks.py:sleep:732",
        name: "sleep",
        file: "tasks.py",
        kind: "sync",
      }),
    ).toBe("stdlib");
  });

  it("classifies diff function keys and collapsible categories", () => {
    expect(classifyFunctionKey("main.py:block")).toBe("app");
    expect(classifyFunctionKey("windows_events.py:IocpProactor._poll")).toBe("stdlib");
    expect(classifyFunctionKey("routing.py:request_response.<locals>.app")).toBe("framework");
    expect(isCollapsibleCategory("framework")).toBe(true);
    expect(isCollapsibleCategory("stdlib")).toBe(true);
    expect(isCollapsibleCategory("app")).toBe(false);
    expect(isCollapsibleCategory("async")).toBe(false);
  });
});
