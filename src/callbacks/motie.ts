import {
    ActionRowBuilder,
    APIInteractionGuildMember,
    APIMessage,
    ButtonBuilder,
    ButtonStyle,
    ChatInputCommandInteraction,
    EmbedBuilder,
    escapeMarkdown,
    RESTPostAPIChannelMessageJSONBody,
    Routes,
} from "discord.js";
import { restClient } from "..";
import { config } from "../config";

const POLL_DURATION_HOURS = 1;
const TWEEDE_KAMER_BLUE = 0x154273;

const SUBMISSION_REMARKS = [
    "De Voorzitter hamert af: de motie staat op de agenda. Het kabinet ontraadt bij voorbaat.",
    "De griffier heeft uw motie met een diepe zucht gestempeld. De stemming is geopend.",
    "Oordeel Kamer! Uw motie is officieel toegevoegd aan de stemmingslijst.",
    "Uw motie is in goede orde ontvangen. De fracties zijn reeds verontwaardigd aan het tweeten.",
    "De motie ligt ter inzage in de plenaire zaal. Vergeet geen punt van orde als u verliest.",
    "Het debat is gesloten, het gesteggel kan beginnen. De stemknoppen zijn vrijgegeven.",
    "De Voorzitter kijkt streng over de bril en laat de motie toch maar in stemming brengen.",
    "Na schorsing wegens hevig rumoer in de zaal is uw motie officieel ingediend.",
] as const;

const buildMotiePoll = (motie: string, displayName: string): RESTPostAPIChannelMessageJSONBody => {
    return {
        poll: {
            question: {
                text: `motie ${displayName}: ${motie}`,
            },
            answers: [
                { poll_media: { text: "VOOR" } },
                { poll_media: { text: "TEGEN" } },
            ],
            duration: POLL_DURATION_HOURS,
        },
    };
};

const pickRandomRemark = (): string => {
    const index = Math.floor(Math.random() * SUBMISSION_REMARKS.length);
    return SUBMISSION_REMARKS[index];
};

/**
 * Formats a Tweede Kamer-style dossier reference ("36 600, nr. 482") derived from the
 * poll message ID when available, so each submission gets a distinct, traceable number.
 */
const buildKamerstukNummer = (pollMessageId?: string): string => {
    const numericSuffix = pollMessageId && /^\d+$/.test(pollMessageId)
        ? Number(BigInt(pollMessageId) % 900n) + 100
        : Math.floor(Math.random() * 900) + 100;
    return `36 600, nr. ${numericSuffix}`;
};

const formatMotieBlockquote = (motieText: string): string => {
    const quotedLines = motieText
        .trim()
        .split(/\r?\n/)
        .map((line) => `> **${escapeMarkdown(line)}**`)
        .join("\n");

    return [
        "> *De Kamer, gehoord de beraadslaging,*",
        quotedLines,
        "> *en gaat over tot de orde van de dag.*",
    ].join("\n");
};

const buildSubmissionReply = (
    motieText: string,
    displayName: string,
    guildId: string | null,
    pollMessageId?: string,
) => {
    const closesAtUnix = Math.floor(Date.now() / 1000) + POLL_DURATION_HOURS * 3600;
    const kamerstukNummer = buildKamerstukNummer(pollMessageId);
    const remark = pickRandomRemark();

    const embed = new EmbedBuilder()
        .setColor(TWEEDE_KAMER_BLUE)
        .setAuthor({ name: "Tweede Kamer der Staten-Generaal • Griffie" })
        .setTitle(`Motie-${displayName} ingediend`)
        .setDescription(`${formatMotieBlockquote(motieText)}\n\n*${remark}*`)
        .addFields(
            { name: "Indiener", value: displayName, inline: true },
            { name: "Kamerstuk", value: kamerstukNummer, inline: true },
            { name: "Stemming sluit", value: `<t:${closesAtUnix}:R>`, inline: true },
        )
        .setFooter({ text: "Aant Jelle Soepbot • Plenaire stemming geopend" })
        .setTimestamp();

    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (guildId && pollMessageId) {
        const pollUrl = `https://discord.com/channels/${guildId}/${config.CHANNEL_ID}/${pollMessageId}`;
        const jumpButton = new ButtonBuilder()
            .setLabel("Naar de stemming")
            .setStyle(ButtonStyle.Link)
            .setURL(pollUrl);
        components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(jumpButton));
    }

    return {
        embeds: [embed],
        components,
        allowedMentions: { parse: [] as const },
    };
};

const motie = async (interaction: ChatInputCommandInteraction) => {
    const motieText = interaction.options.getString("tekst", true);

    let displayName = interaction.user.username;
    if (interaction.guildId) {
        try {
            const apiMember = await restClient.get(
                Routes.guildMember(interaction.guildId, interaction.user.id),
            ) as APIInteractionGuildMember;
            displayName = apiMember?.nick ?? apiMember?.user?.username ?? displayName;
        } catch {
            // ignore and fall back to username
        }
    }

    const createdPoll = await restClient.post(
        Routes.channelMessages(config.CHANNEL_ID),
        { body: buildMotiePoll(motieText, displayName) },
    ) as APIMessage | undefined;

    await interaction.reply(
        buildSubmissionReply(motieText, displayName, interaction.guildId, createdPoll?.id),
    );
};

export default motie;