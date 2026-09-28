"use server";

/** Authenticated server actions for creating and deleting player characters. */
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const attributeNames = [
	"strength",
	"dexterity",
	"constitution",
	"intelligence",
	"wisdom",
	"charisma",
] as const;

type AttributeName = (typeof attributeNames)[number];

/**
 * Reads a required non-empty string from submitted form data.
 * @param formData Character form submission.
 * @param fieldName Required field name.
 * @returns Trimmed field contents.
 * @throws Error when the field is missing or blank.
 */
function readRequiredText(formData: FormData, fieldName: string): string {
	const value = formData.get(fieldName);

	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${fieldName} is required.`);
	}

	return value.trim();
}

/**
 * Reads and validates one ability score from form data.
 * @param formData Character form submission.
 * @param fieldName Ability field to validate.
 * @returns Integer ability score from 1 through 20.
 * @throws Error when the submitted score is invalid.
 */
function readAttribute(formData: FormData, fieldName: AttributeName): number {
	const value = Number(formData.get(fieldName));

	if (!Number.isInteger(value) || value < 1 || value > 20) {
		throw new Error(`${fieldName} must be an integer between 1 and 20.`);
	}

	return value;
}

/**
 * Creates a level-one character for the signed-in user.
 * @param formData Character name, class, optional concept description, and six ability scores.
 * @returns Never returns because successful creation redirects to /characters.
 * @sideEffects Inserts an owned Character record.
 */
export async function createCharacter(formData: FormData): Promise<never> {
	const session = await getServerSession(authOptions);

	if (!session?.user?.id) {
		throw new Error("You must be signed in to create a character.");
	}

	const name = readRequiredText(formData, "name");
	const characterClass = readRequiredText(formData, "class");
	const descriptionValue = formData.get("description");
	const description = typeof descriptionValue === "string" ? descriptionValue.trim().slice(0, 500) : "";
	const portraitPromptValue = formData.get("portraitPrompt");
	const portraitPrompt = typeof portraitPromptValue === "string" ? portraitPromptValue.trim().slice(0, 800) : "";
	const portraitValue = formData.get("portraitDataUrl");
	const portraitDataUrl = typeof portraitValue === "string" ? portraitValue : "";
	if (portraitDataUrl.length > 4_100_000 || (portraitDataUrl && !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(portraitDataUrl))) {
		throw new Error("The generated portrait is invalid or too large.");
	}
	const attributes = Object.fromEntries(
		attributeNames.map((attributeName) => [
			attributeName,
			readAttribute(formData, attributeName),
		]),
	) as Record<AttributeName, number>;

	await prisma.character.create({
		data: {
			name,
			class: characterClass,
			description,
			portraitPrompt,
			portraitDataUrl: portraitDataUrl || null,
			level: 1,
			hp_max: 10,
			hp_current: 10,
			armor_class: 10,
			currency: { create: {} },
			user: { connect: { id: session.user.id } },
			...attributes,
		},
	});

	redirect("/characters");
}

/**
 * Deletes a character only when it belongs to the signed-in user.
 * @param characterId Character record to remove.
 * @returns Never returns because success redirects to /characters.
 * @sideEffects Deletes the owned Character record.
 * @throws Error when signed out or the character is not owned by the user.
 */
export async function deleteCharacter(characterId: string): Promise<never> {
	const session = await getServerSession(authOptions);

	if (!session?.user?.id) {
		throw new Error("You must be signed in to delete a character.");
	}

	const character = await prisma.character.findFirst({
		where: { id: characterId, userId: session.user.id },
	});

	if (!character) {
		throw new Error("Character not found for this user.");
	}

	await prisma.character.delete({ where: { id: character.id } });
	redirect("/characters");
}
