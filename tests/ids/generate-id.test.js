import { describe, expect, it } from "vitest";
import { generateId, ID_PREFIXES } from "../../src/ids/generate-id.js";

describe("generateId", () => {
  it.each(Object.values(ID_PREFIXES))("%sPrefix_ReturnsIdMatchingSchemaPattern", (prefix) => {
    // Arrange / Act
    const id = generateId(prefix);

    // Assert
    expect(id).toMatch(new RegExp(`^${prefix}-[0-9A-HJKMNP-TV-Z]{6}$`));
  });

  it("InjectedRandomBytes_MapsEachByteToAlphabetSymbol", () => {
    // Arrange
    const getRandomValues = (bytes) => {
      bytes.set([0, 1, 10, 31, 32, 255].slice(0, bytes.length));
      return bytes;
    };

    // Act
    const id = generateId("APP", { getRandomValues });

    // Assert
    expect(id).toBe("APP-01AZ0Z");
  });

  it("AllByteValues_NeverProduceExcludedLetters", () => {
    // Arrange
    let next = 0;
    const getRandomValues = (bytes) => {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = next;
        next = (next + 1) % 256;
      }
      return bytes;
    };

    // Act
    const suffixes = Array.from({ length: 100 }, () =>
      generateId("USR", { getRandomValues }).slice("USR-".length),
    );

    // Assert
    expect(suffixes.join("")).not.toMatch(/[ILOU]/);
  });

  it.each([
    ["MissingPrefix", undefined],
    ["NonStringPrefix", 5],
    ["LowercasePrefix", "app"],
    ["TooShortPrefix", "AP"],
    ["TooLongPrefix", "APPS"],
  ])("%s_ThrowsTypeError", (_scenario, prefix) => {
    // Arrange / Act / Assert
    expect(() => generateId(prefix)).toThrow(TypeError);
  });

  it("NonFunctionRandomSource_ThrowsTypeError", () => {
    // Arrange / Act / Assert
    expect(() => generateId("APP", { getRandomValues: "nope" })).toThrow(TypeError);
  });
});
