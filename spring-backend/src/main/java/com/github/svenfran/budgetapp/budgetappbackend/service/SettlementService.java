package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.dto.CartDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.SettlementPaymentDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.*;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils;
import com.github.svenfran.budgetapp.budgetappbackend.helper.Translator;
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartRepository;
import com.github.svenfran.budgetapp.budgetappbackend.repository.CategoryRepository;
import com.github.svenfran.budgetapp.budgetappbackend.repository.SettlementRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.util.List;

/**
 * Ausgleichszahlungen (DIV-74, vorher in CartService). Das {@link Settlement} ist die einzige Wahrheit; die beiden Carts
 * (Zahler +amount, Empfänger -amount, gleiches Datum, Settlement-Kategorie der Gruppe) sind daraus abgeleitete Buchungen
 * und werden nur hier geschrieben – immer beide in derselben Transaktion.
 * <p>
 * Ablauf je Methode: angemeldeten User laden → Request-Struktur prüfen (vor jedem Loader mit Request-Id) → Entities laden
 * → fachliche Prüfungen → Writes. Carts werden nicht live synchronisiert, daher keine Notification.
 * <p>
 * Parteien (DIV-109): Der Handelnde ist immer aktuell Teil der Gruppe und selbst Zahler oder Empfänger. Die Gegenpartei
 * darf ehemalig sein (ausgetreten, entfernt oder Account gelöscht), solange sie in der Mitgliedschaftshistorie der Gruppe
 * steht; für sie gilt nur „Datum ≥ Beginn ihrer ersten Mitgliedschaft“, für aktuelle Parteien weiterhin „Datum in einer
 * Mitgliedschaft“. Ein offener Saldo wird nicht geprüft (Überzahlung erlaubt). Der Cart einer ehemaligen Partei wird wie
 * ihre übrigen Carts als gelöscht markiert ({@code isDeleted}, beim Wiedereintritt setzt GroupService es zurück).
 */
@Service
public class SettlementService {

    static final String SETTLEMENT_CATEGORY_KEY = "categories.default.settlement";

    private final SettlementRepository settlementRepository;
    private final CartRepository cartRepository;
    private final CategoryRepository categoryRepository;
    private final DataLoaderService dataLoaderService;
    private final VerificationService verificationService;
    private final Translator translator;
    private final Clock clock;

    public SettlementService(SettlementRepository settlementRepository, CartRepository cartRepository,
                             CategoryRepository categoryRepository, DataLoaderService dataLoaderService,
                             VerificationService verificationService, Translator translator, Clock clock) {
        this.settlementRepository = settlementRepository;
        this.cartRepository = cartRepository;
        this.categoryRepository = categoryRepository;
        this.dataLoaderService = dataLoaderService;
        this.verificationService = verificationService;
        this.translator = translator;
        this.clock = clock;
    }

    /**
     * Legt ein Settlement und seine beiden Carts an. {@code member} ist der Empfänger, {@code payer} der Zahler – ohne
     * Angabe der angemeldete Nutzer. Mit {@code payer} lässt sich eine erhaltene Zahlung erfassen
     * („Ich habe erhalten von …“, DIV-74); der angemeldete Nutzer muss dabei Zahler oder Empfänger sein und aktuell zur
     * Gruppe gehören. Die Gegenpartei darf ehemalig sein (DIV-109, siehe Klassenbeschreibung).
     *
     * @return Zahler-Cart, dann Empfänger-Cart (beide mit {@code settlementId})
     */
    @Transactional
    public List<CartDto> addSettlementPayment(SettlementPaymentDto dto) throws UserNotFoundException, GroupNotFoundException,
            NotOwnerOrMemberOfGroupException, DatePurchasedNotWithinMembershipPeriodException, InvalidSettlementPaymentException,
            NotPartyOfSettlementException {
        var user = dataLoaderService.getAuthenticatedUser();
        verificationService.verifyValidSettlementPaymentForCreate(dto);
        var group = dataLoaderService.loadGroup(dto.getGroupId());
        var payer = dto.getPayer() == null ? user : dataLoaderService.loadUser(dto.getPayer().getId());
        var receiver = dataLoaderService.loadUser(dto.getMember().getId());
        verificationService.verifyPayerIsNotReceiver(payer, receiver);
        verificationService.verifyIsPartyOfPayment(user, payer, receiver);
        // Nur die Gegenpartei darf ehemalig sein: der Handelnde muss aktuell zur Gruppe gehören (DIV-109, R1)
        verificationService.verifyIsPartOfGroup(user, group);
        var parties = verifyParties(group, payer, receiver, dto.getDatePurchased());
        verificationService.verifyDatePurchasedNotInFuture(dto.getDatePurchased(), LocalDate.now(clock));

        var settlement = new Settlement();
        settlement.setGroup(group);
        settlement.setPayer(payer);
        settlement.setReceiver(receiver);
        settlement.setCreatedBy(user);
        settlement.setAmount(dto.getAmount());
        settlement.setDatePurchased(DateUtils.toDate(dto.getDatePurchased()));
        settlementRepository.save(settlement);

        var category = settlementCategory(group);
        var payerCart = new Cart();
        var receiverCart = new Cart();
        payerCart.setSettlement(settlement);
        receiverCart.setSettlement(settlement);
        payerCart.setDeleted(parties.payerFormer());
        receiverCart.setDeleted(parties.receiverFormer());
        projectCarts(settlement, payerCart, receiverCart, category);
        cartRepository.save(payerCart);
        cartRepository.save(receiverCart);
        return List.of(new CartDto(payerCart), new CartDto(receiverCart));
    }

    /**
     * Ändert Betrag, Datum und – nur durch den Zahler – den Empfänger eines Settlements und setzt beide Carts daraus neu
     * (Ids bleiben, Titel werden in Request-Sprache neu erzeugt). Der Zahler ist nicht änderbar. Das Settlement wird
     * zuerst gesperrt: gleichzeitige Änderungen laufen nacheinander, das Paar ist danach immer vollständig das Ergebnis
     * einer der Änderungen (Last-Write-Wins auf das ganze Paar). Alle Prüfungen laufen vor dem ersten Write. Zahler und
     * (neuer) Empfänger dürfen ehemalig sein (DIV-109); ein neuer ehemaliger Empfänger bekommt einen gelöschten Cart.
     *
     * @return Zahler-Cart, dann Empfänger-Cart
     */
    @Transactional
    public List<CartDto> updateSettlementPayment(SettlementPaymentDto dto) throws UserNotFoundException,
            InvalidSettlementPaymentException, SettlementNotFoundException, NotOwnerOrMemberOfGroupException,
            NotPartyOfSettlementException, ReceiverChangeNotAllowedException, DatePurchasedNotWithinMembershipPeriodException {
        var user = dataLoaderService.getAuthenticatedUser();
        verificationService.verifyValidSettlementPaymentForUpdate(dto);
        var settlement = dataLoaderService.loadSettlementForUpdate(dto.getId());
        var group = settlement.getGroup();
        verificationService.verifyIsPartOfGroup(user, group);
        verificationService.verifyIsPartyOfSettlement(user, settlement);

        var payer = settlement.getPayer();
        var receiverChanged = !dto.getMember().getId().equals(settlement.getReceiver().getId());
        var receiver = receiverChanged ? dataLoaderService.loadUser(dto.getMember().getId()) : settlement.getReceiver();
        if (receiverChanged) {
            verificationService.verifyMayChangeReceiver(user, settlement, receiver);
            verificationService.verifyPayerIsNotReceiver(payer, receiver);
        }
        var parties = verifyParties(group, payer, receiver, dto.getDatePurchased());
        verificationService.verifyDatePurchasedNotInFuture(dto.getDatePurchased(), LocalDate.now(clock));

        var carts = cartRepository.findBySettlementIdOrderByIdAsc(settlement.getId());
        var payerCart = carts.stream().filter(c -> c.getUser().getId().equals(payer.getId())).findFirst().orElse(null);
        var receiverCart = carts.stream().filter(c -> c != payerCart).findFirst().orElse(null);
        if (carts.size() != 2 || payerCart == null || receiverCart == null) {
            throw new IllegalStateException("Settlement " + settlement.getId() + " has no consistent cart pair ("
                    + carts.size() + " carts)");
        }

        settlement.setAmount(dto.getAmount());
        settlement.setDatePurchased(DateUtils.toDate(dto.getDatePurchased()));
        settlement.setReceiver(receiver);
        if (receiverChanged) {
            // Kennzeichen des neuen Empfängers (DIV-109): gelöscht nur, wenn er ehemalig ist; ein Altwert des bisherigen
            // Empfängers gilt nicht mehr. Ohne Wechsel bleibt es unverändert (pflegt GroupService.setIsDeletedForCart).
            receiverCart.setDeleted(parties.receiverFormer());
        }
        projectCarts(settlement, payerCart, receiverCart, payerCart.getCategory());
        return List.of(new CartDto(payerCart), new CartDto(receiverCart));
    }

    /**
     * Löscht ein Settlement mit beiden Carts. Erlaubt für Zahler und Empfänger, solange der Handelnde aktuell Teil der
     * Gruppe ist (Plan A8: auch wenn die andere Partei die Gruppe verlassen hat). Das Settlement wird zuerst gesperrt,
     * damit ein gleichzeitiges Ändern oder Löschen wartet und danach den neuen Stand sieht.
     */
    @Transactional
    public void deleteSettlementPayment(Long settlementId) throws UserNotFoundException, SettlementNotFoundException,
            NotOwnerOrMemberOfGroupException, NotPartyOfSettlementException {
        var user = dataLoaderService.getAuthenticatedUser();
        var settlement = dataLoaderService.loadSettlementForUpdate(settlementId);
        verificationService.verifyIsPartOfGroup(user, settlement.getGroup());
        verificationService.verifyIsPartyOfSettlement(user, settlement);
        // Carts zuerst: cart.settlement_id verweist auf settlement
        cartRepository.deleteAll(cartRepository.findBySettlementIdOrderByIdAsc(settlement.getId()));
        settlementRepository.delete(settlement);
    }

    /** Welche Partei ehemalig ist (nicht mehr aktuell Teil der Gruppe, aber in ihrer Historie). */
    private record Parties(boolean payerFormer, boolean receiverFormer) {
    }

    /**
     * Prüft Zahler und Empfänger (DIV-109): erst Zugehörigkeit beider (aktuell, sonst Historie nötig → 403), dann das
     * Datum (aktuell: in einer Mitgliedschaft; ehemalig: ≥ Beginn der ersten). Zahler vor Empfänger: Liegen beide
     * außerhalb, nennt die Fehlerantwort den Zahler (details.userId, DIV-108).
     */
    private Parties verifyParties(Group group, User payer, User receiver, LocalDate date)
            throws NotOwnerOrMemberOfGroupException, DatePurchasedNotWithinMembershipPeriodException {
        var payerHistory = dataLoaderService.loadMembershipHistoryForGroupAndUser(group.getId(), payer.getId());
        var receiverHistory = dataLoaderService.loadMembershipHistoryForGroupAndUser(group.getId(), receiver.getId());
        var parties = new Parties(isFormerParty(payer, group, payerHistory), isFormerParty(receiver, group, receiverHistory));
        verifyPartyDate(payerHistory, parties.payerFormer(), date, payer.getId());
        verifyPartyDate(receiverHistory, parties.receiverFormer(), date, receiver.getId());
        return parties;
    }

    private boolean isFormerParty(User party, Group group, List<GroupMembershipHistory> history)
            throws NotOwnerOrMemberOfGroupException {
        if (verificationService.isPartOfGroup(party, group)) {
            return false;
        }
        verificationService.verifyHasMembershipHistory(party, history);
        return true;
    }

    private void verifyPartyDate(List<GroupMembershipHistory> history, boolean former, LocalDate date, Long userId)
            throws DatePurchasedNotWithinMembershipPeriodException {
        if (former) {
            verificationService.verifyDateOnOrAfterFirstMembershipStart(history, date, userId);
        } else {
            verificationService.verifyDatePurchasedWithinMembershipPeriod(history, date, userId);
        }
    }

    /**
     * Setzt beide Carts vollständig aus dem Settlement: Zahler +amount, Empfänger -amount, gleiches Datum, Gruppe,
     * Kategorie und Titel in Request-Sprache. {@code isDeleted} bleibt unverändert.
     */
    private void projectCarts(Settlement settlement, Cart payerCart, Cart receiverCart, Category category) {
        projectCart(payerCart, settlement, category, settlement.getPayer(), settlement.getAmount(),
                translator.translate("cart.settlement_to") + " " + formatUsername(settlement.getReceiver().getName()));
        projectCart(receiverCart, settlement, category, settlement.getReceiver(), -settlement.getAmount(),
                translator.translate("cart.settlement_from") + " " + formatUsername(settlement.getPayer().getName()));
    }

    private static void projectCart(Cart cart, Settlement settlement, Category category, User user, double amount,
                                    String title) {
        cart.setTitle(title);
        cart.setDescription("");
        cart.setAmount(amount);
        cart.setDatePurchased(settlement.getDatePurchased());
        cart.setGroup(settlement.getGroup());
        cart.setCategory(category);
        cart.setUser(user);
    }

    /** Settlement-Kategorie der Gruppe per Kennzeichen; fehlt sie, wird sie mit Namen in Request-Sprache angelegt. */
    private Category settlementCategory(Group group) {
        return categoryRepository.findFirstByGroupAndSettlementTrueOrderByIdAsc(group).orElseGet(() -> {
            var category = new Category(null, translator.translate(SETTLEMENT_CATEGORY_KEY), group, null);
            category.setSettlement(true);
            return categoryRepository.save(category);
        });
    }

    private static String formatUsername(String name) {
        if (name != null && name.length() > 10) {
            return name.substring(0, 10) + "...";
        }
        return name;
    }
}
