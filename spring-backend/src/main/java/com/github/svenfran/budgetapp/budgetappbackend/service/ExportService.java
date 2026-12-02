package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.ExportFormat;
import com.github.svenfran.budgetapp.budgetappbackend.constants.UserEnum;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Category;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;
import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupMembershipHistory;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOrMemberOfGroupException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.helper.CsvZipWriter;
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils;
import com.github.svenfran.budgetapp.budgetappbackend.helper.ExcelWriter;
import com.github.svenfran.budgetapp.budgetappbackend.helper.Translator;
import com.github.svenfran.budgetapp.budgetappbackend.helper.export.CartExportRow;
import com.github.svenfran.budgetapp.budgetappbackend.helper.export.ExportUserNames;
import com.github.svenfran.budgetapp.budgetappbackend.helper.export.GroupExport;
import com.github.svenfran.budgetapp.budgetappbackend.helper.export.MembershipExportRow;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import javax.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Ausgabenexport (DIV-68): lädt die Gruppen des Exports und bereitet ihre Ausgaben und Mitgliederhistorie
 * formatneutral auf. Rein lesend; welche Gruppen exportiert werden, entscheidet ausschließlich der Server.
 */
@Service
public class ExportService {

    private final DataLoaderService dataLoaderService;
    private final VerificationService verificationService;
    private final GroupService groupService;
    private final Translator translator;

    public ExportService(DataLoaderService dataLoaderService, VerificationService verificationService,
                         GroupService groupService, Translator translator) {
        this.dataLoaderService = dataLoaderService;
        this.verificationService = verificationService;
        this.groupService = groupService;
        this.translator = translator;
    }

    static final String CONTENT_TYPE_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    static final String CONTENT_TYPE_ZIP = "application/zip";

    /**
     * Schreibt den Export in die Response. Laden und Berechtigungsprüfung laufen vollständig, bevor Header gesetzt
     * oder Bytes geschrieben werden; Fehler werden dadurch normal gemappt (403/404). Eigene Transaktion, weil der
     * Aufruf von loadExportData ein Selbstaufruf ist (am Proxy vorbei).
     *
     * @param groupId mit Angabe nur diese Gruppe, ohne Angabe alle Gruppen des Nutzers (siehe loadExportData)
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public void export(ExportFormat format, Long groupId, HttpServletResponse response)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOrMemberOfGroupException, IOException {
        var groups = loadExportData(groupId);
        boolean allGroups = groupId == null;
        response.setContentType(format == ExportFormat.XLSX ? CONTENT_TYPE_XLSX : CONTENT_TYPE_ZIP);
        response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        response.setHeader("Expires", "0");
        if (format == ExportFormat.XLSX) {
            new ExcelWriter(groups, allGroups, translator).write(response.getOutputStream());
        } else {
            new CsvZipWriter(groups, allGroups, translator).write(response.getOutputStream());
        }
    }

    /**
     * Ein Snapshot über alle exportierten Gruppen. Öffentlich und transaktional, damit auch Aufrufe von außen (über den
     * Spring-Proxy) Lazy Loading in einer eigenen Transaktion ausführen.
     *
     * @param groupId mit Angabe nur diese Gruppe (Nutzer muss Owner oder Mitglied sein), ohne Angabe alle Gruppen, in
     *                denen der Nutzer aktuell Owner oder Mitglied ist, jede genau einmal und nach ID sortiert
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<GroupExport> loadExportData(Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOrMemberOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        List<Group> groups;
        if (groupId != null) {
            var group = dataLoaderService.loadGroup(groupId);
            verificationService.verifyIsPartOfGroup(user, group);
            groups = List.of(group);
        } else {
            groups = groupService.getDistinctGroupsByMemberOrOwner();
        }

        Map<Long, String> userNames = new HashMap<>();
        List<GroupExport> result = new ArrayList<>();
        for (Group group : groups) {
            result.add(toGroupExport(group, userNames));
        }
        return result;
    }

    /**
     * Personennamen erhalten bei Namensgleichheit innerhalb der Gruppe den Zusatz „(#id)“ (DIV-124, {@link
     * ExportUserNames}); die Kollisionsmenge sind alle Nutzer aus Carts und Mitgliedschaften dieser Gruppe – nicht des
     * ganzen Exports, denn jede Gruppe hat eigene Blätter bzw. Dateien.
     */
    private GroupExport toGroupExport(Group group, Map<Long, String> userNames) throws UserNotFoundException {
        var cartList = dataLoaderService.loadCartListForGroup(group.getId());
        var histories = dataLoaderService.loadMembershipHistoryForGroup(group.getId());

        Map<Long, String> displayNames = new LinkedHashMap<>();
        for (GroupMembershipHistory history : histories) {
            displayNames.put(history.getUserId(), userName(history.getUserId(), userNames));
        }
        cartList.forEach(cart -> displayNames.putIfAbsent(cart.getUser().getId(), displayName(cart.getUser().getName())));
        var labels = ExportUserNames.labels(displayNames);

        var carts = cartList.stream()
                .map(cart -> new CartExportRow(
                        labels.get(cart.getUser().getId()),
                        cart.getTitle(),
                        cart.getDescription(),
                        DateUtils.toLocalDate(cart.getDatePurchased()),
                        cart.getAmount(),
                        group.getCurrencyCode().name(),
                        categoryName(cart.getCategory()),
                        cart.getGroup().getName()))
                .toList();

        List<MembershipExportRow> memberships = new ArrayList<>();
        for (GroupMembershipHistory history : histories) {
            memberships.add(new MembershipExportRow(
                    labels.get(history.getUserId()),
                    DateUtils.toLocalDate(history.getMembershipStart()),
                    history.getMembershipEnd() != null ? DateUtils.toLocalDate(history.getMembershipEnd()) : null,
                    history.getType().toString()));
        }
        return new GroupExport(group.getId(), group.getName(), carts, memberships);
    }

    /**
     * Kategoriename im Export: die Settlement-Kategorie in der Export-Sprache (DIV-74, erkannt am Kennzeichen), alle
     * anderen mit ihrem gespeicherten Namen.
     */
    private String categoryName(Category category) {
        return category.isSettlement() ? translator.translate(SettlementService.SETTLEMENT_CATEGORY_KEY) : category.getName();
    }

    /** Ein Nutzer wird pro Export nur einmal geladen, auch wenn er in mehreren Gruppen bzw. Mitgliedschaften vorkommt. */
    private String userName(Long userId, Map<Long, String> userNames) throws UserNotFoundException {
        var name = userNames.get(userId);
        if (name == null) {
            name = displayName(dataLoaderService.loadUser(userId).getName());
            userNames.put(userId, name);
        }
        return name;
    }

    private String displayName(String userName) {
        return UserEnum.USER_DELETED.getName().equals(userName) ? translator.translate("user.deleted") : userName;
    }
}
