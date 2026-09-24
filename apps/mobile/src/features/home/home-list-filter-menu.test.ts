import { describe, expect, it, vi } from "vite-plus/test";

import { buildHomeListFilterMenu } from "./home-list-filter-menu";

describe("buildHomeListFilterMenu", () => {
  it("adds a project scope submenu that selects and clears the same scope as the chips", () => {
    const onProjectChange = vi.fn();
    const menu = buildHomeListFilterMenu({
      environments: [],
      projects: [
        { key: "environment-1:project-1", label: "Codething" },
        { key: "environment-1:project-2", label: "Website" },
      ],
      spaces: [],
      selectedEnvironmentId: null,
      selectedProjectKey: "environment-1:project-1",
      selectedSpace: null,
      onEnvironmentChange: vi.fn(),
      onProjectChange,
      onSpaceChange: vi.fn(),
    });

    const projectMenu = menu.items.find(
      (item) => item.type === "submenu" && item.title === "Project",
    );
    expect(menu.items.some((item) => item.title === "Settings")).toBe(false);
    expect(projectMenu).toMatchObject({
      type: "submenu",
      items: [
        { title: "All projects", state: "off" },
        { title: "Codething", state: "on" },
        { title: "Website", state: "off" },
      ],
    });
    if (projectMenu?.type !== "submenu") throw new Error("Expected project submenu");

    projectMenu.items[0]?.onPress();
    projectMenu.items[2]?.onPress();
    expect(onProjectChange).toHaveBeenNthCalledWith(1, null);
    expect(onProjectChange).toHaveBeenNthCalledWith(2, "environment-1:project-2");
  });

  it("shows a Space submenu only when a project carries a space label", () => {
    const onSpaceChange = vi.fn();
    const baseProps = {
      environments: [],
      projects: [],
      selectedEnvironmentId: null,
      selectedProjectKey: null,
      onEnvironmentChange: vi.fn(),
      onProjectChange: vi.fn(),
      onSpaceChange,
    };

    expect(
      buildHomeListFilterMenu({ ...baseProps, spaces: [], selectedSpace: null }).items.some(
        (item) => item.title === "Space",
      ),
    ).toBe(false);

    const spaceMenu = buildHomeListFilterMenu({
      ...baseProps,
      spaces: ["personal", "work"],
      selectedSpace: "work",
    }).items.find((item) => item.type === "submenu" && item.title === "Space");
    expect(spaceMenu).toMatchObject({
      type: "submenu",
      items: [
        { title: "All spaces", state: "off" },
        { title: "personal", state: "off" },
        { title: "work", state: "on" },
      ],
    });
    if (spaceMenu?.type !== "submenu") throw new Error("Expected space submenu");

    spaceMenu.items[0]?.onPress();
    spaceMenu.items[1]?.onPress();
    expect(onSpaceChange).toHaveBeenNthCalledWith(1, null);
    expect(onSpaceChange).toHaveBeenNthCalledWith(2, "personal");
  });
});
