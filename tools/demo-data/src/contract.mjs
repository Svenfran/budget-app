// Genutzte REST-Verträge (DIV-147, Plan 6.1): eine zentrale Liste, die Client, Fake-Backend, Laufzeit-Prüfung
// (shape-check) und der Vertragstest gegen die Java-DTOs gemeinsam nutzen.
//
// Form-Notation: Objekt = erwartete Felder; `$java` nennt die DTO-Klasse (nur für den Vertragstest).
// Skalare: id (positive Ganzzahl), integer, number, string, boolean, date ("YYYY-MM-DD"), instant (ISO-Zeitpunkt oder
// Epoch-Millis), enum:<JavaEnum>:<A|B|…>. Ein '?' am Ende erlaubt null. Arrays: [elementForm].
// Geprüft werden nur die Felder, die das Werkzeug auswertet; weitere Felder der Antwort sind erlaubt.

export const RECURRENCE = 'enum:RecurrenceType:NONE|DAILY|WEEKLY|MONTHLY|YEARLY';

const User = { $java: 'UserDto', id: 'id' };
const Member = { $java: 'UserDto', id: 'id', userName: 'string' };
const GroupSideNav = {
    $java: 'GroupSideNavDto', id: 'id', name: 'string', currencyCode: 'string', startDate: 'date',
    dateCreated: 'instant', userDto: User
};
const Category = { $java: 'CategoryDto', id: 'id', name: 'string', groupId: 'id', settlement: 'boolean' };
const Cart = {
    $java: 'CartDto', id: 'id', title: 'string', amount: 'number', datePurchased: 'date', groupId: 'id',
    userDto: User, categoryDto: { $java: 'CategoryDto', id: 'id' }, recurrenceType: RECURRENCE,
    hasActiveTemplate: 'boolean', templateId: 'id?', nextExecutionDate: 'date?', settlementId: 'id?'
};
const CartRequest = {
    $java: 'CartDto', title: 'string', description: 'string', amount: 'number', datePurchased: 'date', groupId: 'id',
    categoryDto: { $java: 'CategoryDto', id: 'id', groupId: 'id' }, recurrenceType: RECURRENCE
};
const ShoppingItem = { $java: 'AddEditShoppingItemDto', id: 'id', name: 'string', completed: 'boolean' };
const TimelineEntry = { $java: 'StatisticsTimelineEntryDto', year: 'integer', month: 'integer?', amount: 'number' };
const StatisticsCategory = { $java: 'StatisticsCategoryDto', name: 'string', amount: 'number', settlement: 'boolean' };

/**
 * Endpunkte: method, path (mit {platzhaltern}), controller (für den Mapping-Test), statuses (erfolgreiche Codes),
 * auth (Bearer + DeviceId), request/response (Form oder null), write (schreibender Aufruf außerhalb von Login/Logout).
 */
export const ENDPOINTS = {
    authenticate: {
        method: 'POST', path: '/api/auth/authenticate', controller: 'AuthenticationController', statuses: [200], auth: false,
        request: { $java: 'AuthenticationRequest', email: 'string', password: 'string', deviceId: 'string' },
        response: { $java: 'AuthenticationResponse', id: 'id', name: 'string', token: 'string', refreshToken: 'string' }
    },
    refresh: {
        method: 'POST', path: '/api/auth/refresh', controller: 'AuthenticationController', statuses: [200], auth: false,
        request: { $java: 'RefreshRequest', refreshToken: 'string', deviceId: 'string' },
        response: { $java: 'AuthenticationResponse', token: 'string', refreshToken: 'string' }
    },
    logout: {
        method: 'POST', path: '/api/auth/logout', controller: 'AuthenticationController', statuses: [200], auth: true,
        request: { $java: 'LogoutRequest', refreshToken: 'string' }, response: null
    },
    sidenav: {
        method: 'GET', path: '/api/groups/sidenav', controller: 'GroupController', statuses: [200], auth: true,
        response: [GroupSideNav]
    },
    groupAdd: {
        method: 'POST', path: '/api/groups/add', controller: 'GroupController', statuses: [201], auth: true, write: true,
        request: { $java: 'GroupDto', name: 'string', currencyCode: 'string', startDate: 'date' },
        response: { ...GroupSideNav, $java: 'GroupDto' }
    },
    groupUpdate: {
        method: 'PUT', path: '/api/groups/update', controller: 'GroupController', statuses: [200], auth: true, write: true,
        request: { $java: 'GroupDto', id: 'id', name: 'string', currencyCode: 'string' },
        response: { $java: 'GroupDto', id: 'id', name: 'string', currencyCode: 'string' }
    },
    members: {
        method: 'GET', path: '/api/groups/members/{groupId}', controller: 'GroupController', statuses: [200], auth: true,
        response: { $java: 'GroupMembersDto', ownerId: 'id', members: [Member] }
    },
    history: {
        method: 'GET', path: '/api/groups/history-by-group-and-user/{groupId}', controller: 'GroupController',
        statuses: [200], auth: true,
        response: [{ $java: 'GroupMembershipHistoryDto', startDate: 'instant', endDate: 'instant?', userId: 'id' }]
    },
    invitationCreate: {
        method: 'POST', path: '/api/groups/{groupId}/invitation', controller: 'GroupInvitationController',
        statuses: [200, 201], auth: true, write: true,
        response: { $java: 'GroupInvitationDto', code: 'string', expiresAt: 'instant' }
    },
    invitationRevoke: {
        method: 'DELETE', path: '/api/groups/{groupId}/invitation', controller: 'GroupInvitationController',
        statuses: [204], auth: true, write: true, response: null
    },
    invitationAccept: {
        method: 'POST', path: '/api/invitations/accept', controller: 'GroupInvitationController', statuses: [200],
        auth: true, write: true,
        request: { $java: 'GroupInvitationCodeDto', code: 'string' },
        response: { $java: 'GroupSideNavDto', id: 'id' }
    },
    categories: {
        method: 'GET', path: '/api/groups/categories/{groupId}', controller: 'CategoryController', statuses: [200],
        auth: true, response: [Category]
    },
    categoryAdd: {
        method: 'POST', path: '/api/groups/category/add', controller: 'CategoryController', statuses: [201], auth: true,
        write: true, request: { $java: 'CategoryDto', name: 'string', groupId: 'id' }, response: Category
    },
    categoryUpdate: {
        method: 'PUT', path: '/api/groups/category/update', controller: 'CategoryController', statuses: [200], auth: true,
        write: true, request: { $java: 'CategoryDto', id: 'id', name: 'string', groupId: 'id' }, response: Category
    },
    categoryDelete: {
        method: 'POST', path: '/api/groups/category/delete', controller: 'CategoryController', statuses: [200], auth: true,
        write: true, request: { $java: 'CategoryDto', id: 'id', name: 'string', groupId: 'id' }, response: null
    },
    carts: {
        method: 'GET', path: '/api/carts/carts-by-groupid/{groupId}', controller: 'CartController', statuses: [200],
        auth: true, response: [Cart]
    },
    cartAdd: {
        method: 'POST', path: '/api/carts/add', controller: 'CartController', statuses: [201], auth: true, write: true,
        request: CartRequest, response: Cart
    },
    cartUpdate: {
        // CartController.updateCart antwortet mit 201
        method: 'PUT', path: '/api/carts/update', controller: 'CartController', statuses: [201], auth: true, write: true,
        request: { ...CartRequest, id: 'id', templateUpdateSelected: 'boolean' }, response: Cart
    },
    shoppingLists: {
        method: 'GET', path: '/api/groups/shopping-lists-with-items/{groupId}', controller: 'ShoppingListController',
        statuses: [200], auth: true,
        response: [{
            $java: 'ShoppingListDto', id: 'id', name: 'string',
            shoppingItems: [{ ...ShoppingItem, $java: 'ShoppingItemDto' }]
        }]
    },
    shoppingListAdd: {
        method: 'POST', path: '/api/groups/shopping-list/add', controller: 'ShoppingListController', statuses: [201],
        auth: true, write: true, request: { $java: 'AddEditShoppingListDto', name: 'string', groupId: 'id' },
        response: { $java: 'AddEditShoppingListDto', id: 'id', name: 'string' }
    },
    shoppingListUpdate: {
        method: 'PUT', path: '/api/groups/shopping-list/update', controller: 'ShoppingListController', statuses: [201],
        auth: true, write: true, request: { $java: 'AddEditShoppingListDto', id: 'id', name: 'string', groupId: 'id' },
        response: { $java: 'AddEditShoppingListDto', id: 'id', name: 'string' }
    },
    shoppingItemsAdd: {
        method: 'POST', path: '/api/groups/shopping-list/add-items', controller: 'ShoppingItemController',
        statuses: [201], auth: true, write: true,
        request: { $java: 'AddShoppingItemsDto', groupId: 'id', shoppingListId: 'id', names: ['string'] },
        response: [ShoppingItem]
    },
    shoppingItemUpdate: {
        method: 'PUT', path: '/api/groups/shopping-list/update-item', controller: 'ShoppingItemController',
        statuses: [201], auth: true, write: true,
        request: {
            $java: 'AddEditShoppingItemDto', id: 'id', name: 'string', completed: 'boolean', shoppingListId: 'id',
            groupId: 'id'
        },
        response: ShoppingItem
    },
    spendings: {
        method: 'GET', path: '/api/spendings/{groupId}', controller: 'SpendingsOverviewController', statuses: [200],
        auth: true,
        response: {
            $java: 'SpendingsOverviewDto',
            spendingsTotalYear: {
                $java: 'SpendingsOverviewTotalYearDto', sumTotalYear: 'number',
                spendingsTotalUser: [{ $java: 'SpendingsOverviewUserDto', userId: 'id', sum: 'number', diff: 'number' }]
            }
        }
    },
    statistics: {
        method: 'GET', path: '/api/statistics', controller: 'StatisticsController', statuses: [200], auth: true,
        query: ['groupId', 'period', 'year'],
        response: {
            $java: 'StatisticsDto', totalSpent: 'number',
            groupView: {
                $java: 'StatisticsGroupViewDto', cartCount: 'integer', timeline: [TimelineEntry],
                categories: [StatisticsCategory]
            }
        }
    }
};

/** Lesende Endpunkte, die `verify --contract-only` in Phase 2 belegt (Plan 6.1, Zeile „Phase 2“). */
export const PHASE2_READ_ENDPOINTS = ['authenticate', 'refresh', 'logout', 'sidenav', 'members', 'history', 'categories',
    'carts', 'shoppingLists', 'spendings', 'statistics'];

/** Setzt Pfadparameter ein; Werte müssen positive Ganzzahlen sein (es werden nur Server-Ids eingesetzt). */
export function buildPath(endpoint, params = {}) {
    return endpoint.path.replace(/\{(\w+)\}/g, (_, name) => {
        const value = params[name];
        if (!Number.isInteger(value) || value <= 0) throw new Error(`Pfadparameter ${name} fehlt oder ist keine Id`);
        return String(value);
    });
}
